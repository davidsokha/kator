import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

// This preflight intentionally has no inference or sign-in request.
assert.deepEqual(Object.keys(os.networkInterfaces()), ['lo']);
assert.notEqual(process.getuid(), 0);
assert(!fs.existsSync('/var/run/docker.sock'));
const root = fs.mkdtempSync('/tmp/kator-app-server-');
const home = path.join(root, 'home');
const workspace = path.join(root, 'workspace');
fs.mkdirSync(home);
fs.mkdirSync(workspace, { mode: 0o555 });
const binary = '/opt/kator-codex';
const env = { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
const schema = path.join(root, 'schema');
const options = { cwd: workspace, env, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] };
const version = execFileSync(binary, ['--version'], options).toString().trim();
execFileSync(
  binary,
  ['app-server', 'generate-json-schema', '--experimental', '--out', schema],
  options,
);
const supportedSchemas = [
  'v2/GetAccountParams.json',
  'v2/ThreadStartParams.json',
  'v2/ThreadResumeParams.json',
  'v2/TurnStartParams.json',
  'v2/TurnInterruptParams.json',
  'DynamicToolCallParams.json',
  'DynamicToolCallResponse.json',
];
for (const file of supportedSchemas) assert(fs.existsSync(path.join(schema, file)), file);
const params = JSON.parse(fs.readFileSync(path.join(schema, 'v2/TurnStartParams.json'), 'utf8'));
assert(Object.hasOwn(params.properties, 'effort'));

const namespaceEnabled = process.argv.includes('--fixture-namespace');
const fixtureEnabled = process.argv.includes('--fixture-turn');
let modelSawTool = false;
let modelSawResult = false;
let fixtureRequests = 0;
const fixture = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) return res.writeHead(413).end();
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end();
    return;
  }
  fixtureRequests++;
  const parsed = JSON.parse(body);
  const declarations = [
    ...(parsed.tools ?? []),
    ...parsed.input.flatMap((entry) => entry.tools ?? []),
  ];
  modelSawTool ||= declarations.some(
    (tool) =>
      tool.name === 'get_project_summary' ||
      tool.tools?.some((child) => child.name === 'get_project_summary'),
  );
  modelSawResult ||=
    parsed.input?.some(
      (item) =>
        item.type === 'function_call_output' &&
        item.call_id === 'call_summary' &&
        JSON.stringify(item.output).includes('fixture-project'),
    ) === true;
  const item =
    fixtureRequests === 1
      ? {
          type: 'function_call',
          id: 'fc_fixture',
          call_id: 'call_summary',
          name: 'get_project_summary',
          ...(namespaceEnabled ? { namespace: 'kator' } : {}),
          arguments: '{}',
          status: 'completed',
        }
      : {
          type: 'message',
          role: 'assistant',
          id: 'msg_fixture',
          status: 'completed',
          content: [{ type: 'output_text', text: 'fixture-project', annotations: [] }],
        };
  const response = {
    id: `resp_${fixtureRequests}`,
    object: 'response',
    model: parsed.model,
    status: 'completed',
    output: [item],
    usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
  };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const emit = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  emit('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  emit('response.output_item.added', { item, output_index: 0 });
  emit('response.output_item.done', { item, output_index: 0 });
  emit('response.completed', { response });
  res.end();
});
const providerArgs = ['-c', 'model_provider="openai"'];
if (fixtureEnabled) {
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  providerArgs.push(
    '-c',
    'model_provider="kator-fixture"',
    '-c',
    'model_providers.kator-fixture.name="Kator fixture"',
    '-c',
    `model_providers.kator-fixture.base_url="http://127.0.0.1:${fixture.address().port}/v1"`,
    '-c',
    'model_providers.kator-fixture.request_max_retries=0',
    '-c',
    'model_providers.kator-fixture.stream_max_retries=0',
  );
}

const child = spawn(
  binary,
  ['app-server', '--stdio', '-c', 'analytics.enabled=false', ...providerArgs],
  { cwd: workspace, env, stdio: ['pipe', 'pipe', 'ignore'] },
);
const closed = once(child, 'close');
const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
const iterator = lines[Symbol.asyncIterator]();
let id = 0;
async function request(method, params) {
  id += 1;
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  for (let i = 0; i < 64; i++) {
    const message = await iterator.next();
    if (message.done) throw new Error(`App Server closed during ${method}`);
    assert(message.value.length <= 256 * 1024);
    const response = JSON.parse(message.value);
    if (response.id === id && !response.method) {
      if (response.error)
        throw new Error(
          `App Server rejected ${method} (${response.error.code}): ${response.error.message}`,
        );
      return response.result;
    }
    // Decline anything that expects a client decision. No tools are installed.
    if (response.method && response.id !== undefined) {
      child.stdin.write(
        JSON.stringify({
          id: response.id,
          error: { code: -32601, message: 'Unavailable in preflight' },
        }) + '\n',
      );
    }
  }
  throw new Error(`App Server did not respond to ${method} within the message bound`);
}

const timeout = setTimeout(() => child.kill('SIGKILL'), 10_000);
try {
  await request('initialize', {
    clientInfo: { name: 'kator-preflight', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write('{"method":"initialized"}\n');
  const status = await request('account/read', { refreshToken: false });
  assert.equal(status.account, null);
  const thread = await request('thread/start', {
    cwd: workspace,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    model: 'gpt-6.2-sol',
    ephemeral: true,
    dynamicTools: namespaceEnabled
      ? [
          {
            type: 'namespace',
            name: 'kator',
            description: 'Kator project tools',
            tools: [
              {
                type: 'function',
                name: 'get_project_summary',
                description: 'Read the synthetic project summary.',
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                deferLoading: false,
              },
            ],
          },
        ]
      : [
          {
            type: 'function',
            name: 'get_project_summary',
            description: 'Read the current synthetic Kator project summary and its projectId.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            deferLoading: false,
          },
        ],
  });
  assert(typeof thread.thread?.id === 'string' && thread.thread.id.length > 0);
  let fixtureToolCallback = false;
  if (fixtureEnabled) {
    const { turn } = await request('turn/start', {
      threadId: thread.thread.id,
      effort: 'low',
      input: [{ type: 'text', text: 'Call get_project_summary.', text_elements: [] }],
    });
    for (let i = 0; i < 256; i++) {
      const event = await iterator.next();
      if (event.done) throw new Error('Offline turn ended without terminal event');
      const message = JSON.parse(event.value);
      if (message.method === 'item/tool/call') {
        assert.equal(message.params.threadId, thread.thread.id);
        assert.equal(message.params.turnId, turn.id);
        assert.equal(message.params.tool, 'get_project_summary');
        assert.deepEqual(message.params.arguments, {});
        fixtureToolCallback = true;
        child.stdin.write(
          JSON.stringify({
            id: message.id,
            result: {
              success: true,
              contentItems: [{ type: 'inputText', text: '{"projectId":"fixture-project"}' }],
            },
          }) + '\n',
        );
      } else if (message.method === 'turn/completed') {
        assert.equal(message.params.turn.status, 'completed');
        break;
      }
    }
    assert(fixtureToolCallback && modelSawResult, 'Dynamic tool callback round-trip failed');
  }
  console.log(
    JSON.stringify(
      {
        version,
        transport: 'stdio',
        initialized: true,
        isolatedAccount: 'signed-out',
        nativeThreadIdIssued: true,
        threadStartAcceptedWithDynamicToolDefinition: true,
        supportedSchemas,
        turnEffortField: true,
        fixtureToolCallback,
        fixtureRequests,
        registrationShape: namespaceEnabled ? 'namespace' : 'function',
        modelSawTool,
        modelSawResult,
        inferenceCalls: 0,
      },
      null,
      2,
    ),
  );
} finally {
  fixture.closeAllConnections();
  fixture.close();
  lines.close();
  child.stdin.end();
  child.kill('SIGTERM');
  try {
    await closed;
  } finally {
    clearTimeout(timeout);
  }
}
