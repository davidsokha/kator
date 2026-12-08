import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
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

const child = spawn(
  binary,
  ['app-server', '--stdio', '-c', 'analytics.enabled=false', '-c', 'model_provider="openai"'],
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
    if (response.id === id) {
      if (response.error) throw new Error(`App Server rejected ${method} (${response.error.code})`);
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
  });
  assert(typeof thread.thread?.id === 'string' && thread.thread.id.length > 0);
  console.log(
    JSON.stringify(
      {
        version,
        transport: 'stdio',
        initialized: true,
        isolatedAccount: 'signed-out',
        nativeThreadIdIssued: true,
        supportedSchemas,
        turnEffortField: true,
        inferenceCalls: 0,
      },
      null,
      2,
    ),
  );
} finally {
  lines.close();
  child.stdin.end();
  child.kill('SIGTERM');
  try {
    await closed;
  } finally {
    clearTimeout(timeout);
  }
}
