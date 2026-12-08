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

// gpt-6.2-sol is `code_mode_only` in the bundled 0.174.0 catalog, so dynamic
// tools are reachable only through the `exec` custom tool (upstream
// core/tests/suite/code_mode_dynamic_tools_tests.rs). The positive control uses
// that test's plain `lookup` tool; the default run substitutes the Kator tool.
const upstreamControl = process.argv.includes('--upstream-control');
const namespaceEnabled = !upstreamControl;
const toolName = upstreamControl ? 'lookup' : 'get_project_summary';
const codeModeName = upstreamControl ? 'lookup' : 'kator__get_project_summary';
const toolInput = upstreamControl ? { key: 'A' } : {};
const toolSchema = upstreamControl
  ? {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
      additionalProperties: false,
    }
  : { type: 'object', properties: {}, additionalProperties: false };
const fixtureModel = 'gpt-6.2-sol';
const fixtureEnabled = process.argv.includes('--fixture-turn');
let modelSawTool = false;
let modelSawResult = false;
let fixtureRequests = 0;
const observed = {};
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
  const exec = declarations
    .flatMap((tool) => (tool.type === 'namespace' ? (tool.tools ?? []) : [tool]))
    .find((tool) => tool.name === 'exec');
  // The fixture may call only what the outgoing request declares.
  const visible =
    exec !== undefined &&
    new RegExp(`declare const tools: \\{ ${codeModeName}\\(`).test(exec.description ?? '');
  if (fixtureRequests === 1) {
    observed.declarationNames = declarations.map((tool) => tool.name);
    observed.declarationShape = declarations.map((tool) => [
      tool.type,
      tool.name,
      (tool.tools ?? []).map((child) => `${child.type}:${child.name}`),
    ]);
    observed.execDeclared = exec !== undefined;
    observed.toolInExecDeclaration = visible;
    observed.toolDeclaredDirectly = declarations.some(
      (tool) =>
        tool.name === toolName ||
        (tool.name === 'kator' && tool.tools?.some((child) => child.name === toolName)),
    );
  }
  modelSawTool ||= visible;
  if (fixtureRequests === 1 && !visible) {
    res
      .writeHead(400, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: { message: 'Fixture refused to invoke an undeclared tool' } }));
    return;
  }
  modelSawResult ||=
    parsed.input?.some(
      (item) =>
        item.type === 'custom_tool_call_output' &&
        item.call_id === 'call_summary' &&
        JSON.stringify(item.output).includes(upstreamControl ? 'lookup-A' : 'fixture-project'),
    ) === true;
  const item =
    fixtureRequests === 1
      ? {
          type: 'custom_tool_call',
          id: 'ctc_fixture',
          call_id: 'call_summary',
          name: 'exec',
          input: `const r = await tools.${codeModeName}(${JSON.stringify(toolInput)});\ntext(JSON.stringify(r));`,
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
    model: fixtureModel,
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
                name: toolName,
                description: 'Read the synthetic project summary.',
                inputSchema: toolSchema,
                deferLoading: false,
              },
            ],
          },
        ]
      : [
          {
            name: toolName,
            description: 'Read the current synthetic Kator project summary and its projectId.',
            inputSchema: toolSchema,
          },
        ],
  });
  assert(typeof thread.thread?.id === 'string' && thread.thread.id.length > 0);
  let fixtureToolCallback = false;
  if (fixtureEnabled) {
    const { turn } = await request('turn/start', {
      threadId: thread.thread.id,
      effort: 'low',
      input: [{ type: 'text', text: `Call ${toolName}.`, text_elements: [] }],
    });
    for (let i = 0; i < 256; i++) {
      const event = await iterator.next();
      if (event.done) throw new Error('Offline turn ended without terminal event');
      const message = JSON.parse(event.value);
      if (message.method === 'item/tool/call') {
        assert.equal(message.params.threadId, thread.thread.id);
        assert.equal(message.params.turnId, turn.id);
        assert.equal(message.params.tool, toolName);
        assert.equal(message.params.namespace ?? null, namespaceEnabled ? 'kator' : null);
        assert.deepEqual(message.params.arguments, toolInput);
        fixtureToolCallback = true;
        child.stdin.write(
          JSON.stringify({
            id: message.id,
            result: {
              success: true,
              contentItems: [
                {
                  type: 'inputText',
                  text: upstreamControl ? 'lookup-A' : '{"projectId":"fixture-project"}',
                },
              ],
            },
          }) + '\n',
        );
      } else if (message.method === 'warning' || message.method === 'error') {
        observed.warnings = [
          ...(observed.warnings ?? []),
          String(message.params?.message ?? message.params?.error?.message ?? '').slice(0, 300),
        ];
      } else if (message.method === 'turn/completed') {
        observed.turnStatus = message.params.turn.status;
        observed.turnError = message.params.turn.error?.message?.slice(0, 300) ?? null;
        if (message.params.turn.status !== 'completed') console.error(JSON.stringify(observed));
        assert.equal(message.params.turn.status, 'completed');
        break;
      }
    }
    assert(
      modelSawTool && fixtureToolCallback && modelSawResult,
      `Dynamic tool callback round-trip failed: ${JSON.stringify({ fixtureToolCallback, modelSawTool, modelSawResult, observed: { ...observed, declarationShape: undefined } })}`,
    );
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
        codeModeName,
        observed,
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
