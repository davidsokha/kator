import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';

const [provider, model, effort] = process.argv.slice(2);
assert(['codex', 'claude'].includes(provider));
const codex = provider === 'codex';
assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model));
assert(
  (codex ? ['low', 'medium', 'high', 'xhigh'] : ['low', 'medium', 'high', 'xhigh', 'max']).includes(
    effort,
  ),
);
assert.equal(process.getuid(), 10001);
assert.deepEqual(Object.keys(await import('node:os').then((os) => os.networkInterfaces())), ['lo']);
assert(!fs.existsSync('/var/run/docker.sock'));

const home = fs.mkdtempSync('/tmp/kator-cli-');
const requests = [];
const server = http.createServer(async (request, response) => {
  try {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 1024 * 1024) throw new Error('Probe body exceeded limit');
    }
    if (request.method === 'POST' && /\/v1\/(responses|messages)(\?|$)/.test(request.url)) {
      const parsed = JSON.parse(body);
      requests.push({
        model: parsed.model,
        effort: codex ? parsed.reasoning?.effort : parsed.output_config?.effort,
        expectedCredential: codex
          ? request.headers.authorization === 'Bearer kator-offline-key'
          : request.headers['x-api-key'] === 'kator-offline-key',
      });
    }
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({ error: { type: 'invalid_request_error', message: 'Kator offline probe' } }),
    );
  } catch {
    response.destroy();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
const effortArgs = codex
  ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`]
  : ['--effort', effort];
const args = codex
  ? [
      'exec',
      '--json',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '--disable',
      'apps',
      '--skip-git-repo-check',
      '-c',
      'model_provider="kator-probe"',
      '-c',
      'model_providers.kator-probe.name="Kator offline probe"',
      '-c',
      `model_providers.kator-probe.base_url=${JSON.stringify(base + '/v1')}`,
      '-c',
      'model_providers.kator-probe.env_key="OPENAI_API_KEY"',
      '-c',
      'model_providers.kator-probe.request_max_retries=0',
      '-c',
      'model_providers.kator-probe.stream_max_retries=0',
      '-m',
      model,
      ...effortArgs,
      '-',
    ]
  : [
      '--bare',
      '--print',
      '--restricted',
      '--tools',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--no-session-persistence',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      model,
      ...effortArgs,
    ];

const version = execFileSync('/opt/kator-provider', ['--version'], {
  env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home },
  encoding: 'utf8',
  timeout: 5_000,
  maxBuffer: 4096,
}).trim();
const start = performance.now();
try {
  const child = spawn('/opt/kator-provider', args, {
    cwd: '/tmp',
    env: {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: home,
      TMPDIR: '/tmp',
      ...(codex
        ? { OPENAI_API_KEY: 'kator-offline-key', OPENAI_BASE_URL: `${base}/v1` }
        : {
            ANTHROPIC_API_KEY: 'kator-offline-key',
            ANTHROPIC_BASE_URL: base,
            DISABLE_NONESSENTIAL_MODEL_CALLS: '1',
            CLAUDE_CODE_MAX_RETRIES: '0',
          }),
    },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  child.stdin.on('error', () => {});
  child.stdin.end('Return a proposal to trim the synthetic four-second clip to three seconds.');
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  try {
    await once(child, 'close');
  } finally {
    clearTimeout(timer);
  }
} finally {
  server.closeAllConnections();
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
}
const evidence = {
  provider,
  version,
  requestedModel: model,
  requestedEffort: effort,
  requests,
  probeLatencyMs: Math.round(performance.now() - start),
  tokenUsage: null,
  costUsd: null,
};
console.log(JSON.stringify(evidence));
assert(requests.length > 0, 'CLI did not reach the loopback fixture');
for (const observed of requests) {
  assert.deepEqual(observed, { model, effort, expectedCredential: true });
}
// Codex's custom provider disables request and stream retries. Claude Code can
// dispatch additional vendor-internal requests within the one CLI invocation.
if (codex) assert.equal(requests.length, 1);
