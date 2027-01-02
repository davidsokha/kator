import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata, UiCommandEnvelope } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  detectBubblewrapSupport,
  ClaudeCliAdapter,
  CodexCliAdapter,
  ProjectManager,
  SessionManager,
  buildScrubbedProviderEnv,
  createDefaultServerConfig,
  prepareProviderSandbox,
  sha256Hex,
  startLocalServer,
} from './index.js';
import { resolveWindowsProviderSandbox } from './runtime-tools.js';

vi.mock('node:child_process', async (original) => {
  const { withScriptSpawn } = await import('./test-support/script-spawn.js');
  return withScriptSpawn(await original());
});

const tempDirs: string[] = [];
const windowsSandboxHelper = process.platform === 'win32' ? resolveWindowsProviderSandbox() : null;

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

function writeExecutableStub(filePath: string, scriptBody: string): void {
  fs.writeFileSync(filePath, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
  fs.chmodSync(filePath, 0o755);
}

function setupProject(): {
  root: string;
  projectDir: string;
  runtimeDir: string;
  pm: ProjectManager;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-g3-cli-'));
  tempDirs.push(root);
  const projectDir = path.join(root, 'Proj.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const mediaPath = path.join(originalsDir, 'clip-01.mp4');
  const buf = Buffer.from('readonly-clip-01-bytes');
  fs.writeFileSync(mediaPath, buf);
  fs.chmodSync(mediaPath, 0o444);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: 'proj-cli',
    name: 'CLI Parity Test',
    defaultTimebase: { rateNumerator: 30000, rateDenominator: 1001 },
    activeRevision: 'rev-0001',
    locks: [],
    assets: [
      {
        assetId: 'asset-01',
        aliasPath: 'assets/originals/clip-01.mp4',
        locator: mediaPath,
        sha256: sha256Hex(buf),
        duration: createRationalTime('150', 30000, 1001),
        codec: 'h264',
        width: 1920,
        height: 1080,
        readOnly: true,
      },
    ],
  };

  const initialFilmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="track-main">
  <video id="clip-01" src="assets/originals/clip-01.mp4#t=0,1.001" at="0"></video>
</section>
</body>
</html>
`;

  const pm = ProjectManager.initialize({
    projectDir,
    runtimeDir,
    metadata,
    initialFilmHtml,
  });

  return { root, projectDir, runtimeDir, pm };
}

describe('@kator/server Codex & Claude provider adapters + OS containment', () => {
  it.skipIf(!detectBubblewrapSupport())(
    'keeps the canonical project and originals outside the provider mount namespace',
    () => {
      const { root, projectDir, runtimeDir, pm } = setupProject();
      pm.close();
      const protectedPath = path.join(projectDir, 'must-not-be-visible.txt');
      fs.writeFileSync(protectedPath, 'private canonical project marker');
      const sandbox = prepareProviderSandbox({
        runtimeDir,
        projectDir,
        sessionId: 'os-containment-test',
        provider: 'codex',
        projectSummary: { projectId: 'proj-cli', projectDir },
        shotsSummary: { assets: [] },
        passProviderAuthEnv: false,
        osSandboxMode: 'required',
        allowLiveExecution: false,
        hostEnv: { PATH: '/usr/bin:/bin', HOME: path.join(root, 'host-home') },
      });

      try {
        const launch = sandbox.buildLaunchSpec(process.execPath, [
          '-e',
          `const fs=require('node:fs');if(fs.readdirSync('/tmp').length!==0)process.exit(3);process.stdout.write(JSON.stringify({home:process.env.HOME,cwd:process.cwd()}))`,
        ]);
        const output = execFileSync(launch.command, [...launch.args], {
          cwd: launch.cwd,
          env: launch.env,
          encoding: 'utf8',
          timeout: 10_000,
        });
        const observed = JSON.parse(output) as { home: string; cwd: string };
        expect(launch.containedWithOsSandbox).toBe(true);
        expect(observed.home).toBe('/sandbox/home');
        expect(observed.cwd).toBe('/sandbox/workspace');
        expect(launch.args.join(' ')).not.toContain(projectDir);
        expect(launch.networkEgressRestricted).toBe(false);
      } finally {
        sandbox.cleanup();
      }
    },
  );

  it.skipIf(!detectBubblewrapSupport())(
    'mounts a local signed-in profile without forwarding API keys or config overrides',
    () => {
      const { root, projectDir, runtimeDir, pm } = setupProject();
      pm.close();
      const profileRoot = path.join(root, 'profile');
      const claudeDir = path.join(profileRoot, '.claude');
      const claudeConfig = path.join(profileRoot, '.claude.json');
      fs.mkdirSync(claudeDir, { recursive: true });
      fs.writeFileSync(path.join(claudeDir, '.credentials.json'), '{"signedIn":true}\n');
      fs.writeFileSync(claudeConfig, '{"signedIn":true}\n');
      const localProfile = {
        kind: 'claude' as const,
        configDir: fs.realpathSync(claudeDir),
        configFile: fs.realpathSync(claudeConfig),
      };
      expect(() =>
        prepareProviderSandbox({
          runtimeDir,
          projectDir,
          sessionId: 'local-profile-api-key',
          provider: 'claude',
          projectSummary: {},
          shotsSummary: {},
          passProviderAuthEnv: true,
          osSandboxMode: 'required',
          allowLiveExecution: true,
          localProfile,
          hostEnv: { PATH: '/usr/bin:/bin', HOME: path.join(root, 'host-home') },
        }),
      ).toThrow(/never forwards a provider API key/);

      const sandbox = prepareProviderSandbox({
        runtimeDir,
        projectDir,
        sessionId: 'local-profile-test',
        provider: 'claude',
        projectSummary: {},
        shotsSummary: {},
        passProviderAuthEnv: false,
        osSandboxMode: 'required',
        allowLiveExecution: true,
        localProfile,
        hostEnv: {
          PATH: '/usr/bin:/bin',
          HOME: path.join(root, 'host-home'),
          ANTHROPIC_API_KEY: 'sk-ant-unused',
        },
      });
      try {
        const launch = sandbox.buildLaunchSpec(process.execPath, [
          '-e',
          `const fs=require('node:fs');process.stdout.write(JSON.stringify({home:process.env.HOME,configDir:process.env.CLAUDE_CONFIG_DIR??null,apiKey:process.env.ANTHROPIC_API_KEY??null,creds:fs.readFileSync('/sandbox/home/.claude/.credentials.json','utf8').trim(),config:fs.readFileSync('/sandbox/home/.claude.json','utf8').trim()}))`,
        ]);
        const output = execFileSync(launch.command, [...launch.args], {
          cwd: launch.cwd,
          env: launch.env,
          encoding: 'utf8',
          timeout: 10_000,
        });
        expect(JSON.parse(output)).toEqual({
          home: '/sandbox/home',
          configDir: null,
          apiKey: null,
          creds: '{"signedIn":true}',
          config: '{"signedIn":true}',
        });
        expect(launch.containedWithOsSandbox).toBe(true);
        expect(launch.networkEgressRestricted).toBe(false);
      } finally {
        sandbox.cleanup();
      }
    },
  );

  describe.skipIf(process.platform !== 'win32' || !windowsSandboxHelper)(
    'Windows AppContainer for a local signed-in profile',
    () => {
      const appContainerAces = (file: string): number =>
        execFileSync('icacls', [file], { encoding: 'utf8' }).match(/S-1-15-2-\d/g)?.length ?? 0;

      const prepare = () => {
        const { root, projectDir, runtimeDir, pm } = setupProject();
        pm.close();
        const profileDir = path.join(root, 'profile', '.claude');
        fs.mkdirSync(profileDir, { recursive: true });
        fs.writeFileSync(path.join(profileDir, '.credentials.json'), '{"token":"original"}');
        fs.writeFileSync(path.join(profileDir, 'history.jsonl'), 'other project history');
        // Grants go on a private copy of Node, so the assertions cannot see other runs.
        const node = path.join(root, 'node.exe');
        fs.copyFileSync(process.execPath, node);
        const stateDir = path.join(runtimeDir, 'provider-state', 'claude-win-test');
        fs.mkdirSync(stateDir, { recursive: true });
        const sandbox = prepareProviderSandbox({
          runtimeDir,
          projectDir,
          sessionId: 'win-appcontainer-test',
          provider: 'claude',
          projectSummary: {},
          shotsSummary: {},
          passProviderAuthEnv: false,
          osSandboxMode: 'required',
          allowLiveExecution: true,
          localProfile: { kind: 'claude', configDir: fs.realpathSync(profileDir) },
          stateDir,
          windowsSandboxExecutable: windowsSandboxHelper!,
        });
        return { projectDir, profileDir, node, stateDir, sandbox };
      };

      it('exposes only the sign-in copy and returns a refreshed token on cleanup', () => {
        const { projectDir, profileDir, node, stateDir, sandbox } = prepare();
        const marker = path.join(projectDir, 'must-not-be-visible.txt');
        fs.writeFileSync(marker, 'private canonical project marker');
        const script = `
          const fs = require('node:fs'), path = require('node:path');
          const attempt = (fn) => { try { fn(); return 'allowed'; } catch (e) { return e.code; } };
          const config = process.env.CLAUDE_CONFIG_DIR;
          const out = {
            config,
            credential: fs.readFileSync(path.join(config, '.credentials.json'), 'utf8'),
            project: attempt(() => fs.readFileSync(${JSON.stringify(marker)})),
            hostCredential: attempt(() => fs.readFileSync(${JSON.stringify(path.join(profileDir, '.credentials.json'))})),
            hostHistory: attempt(() => fs.readFileSync(${JSON.stringify(path.join(profileDir, 'history.jsonl'))})),
            workspaceWrite: attempt(() => fs.writeFileSync('planted.txt', 'x')),
          };
          fs.writeFileSync(path.join(config, '.credentials.json'), '{"token":"refreshed"}');
          process.stdout.write(JSON.stringify(out));
        `;
        try {
          const launch = sandbox.buildLaunchSpec(node, ['-e', script]);
          expect(launch.containedWithOsSandbox).toBe(true);
          expect(launch.cwd).toBe(`${stateDir}-workspace`);
          const output = execFileSync(launch.command, [...launch.args], {
            cwd: launch.cwd,
            env: launch.env,
            encoding: 'utf8',
            timeout: 20_000,
          });
          expect(JSON.parse(output)).toEqual({
            config: stateDir,
            credential: '{"token":"original"}',
            project: 'EPERM',
            hostCredential: 'EPERM',
            hostHistory: 'EPERM',
            workspaceWrite: 'EPERM',
          });
        } finally {
          sandbox.cleanup();
        }
        expect(fs.readFileSync(path.join(profileDir, '.credentials.json'), 'utf8')).toBe(
          '{"token":"refreshed"}',
        );
        expect(fs.existsSync(path.join(stateDir, '.credentials.json'))).toBe(false);
        expect(fs.existsSync(`${stateDir}-workspace`)).toBe(false);
        expect(appContainerAces(node)).toBe(0);
        expect(appContainerAces(stateDir)).toBe(0);
      }, 30_000);

      it('revokes its grants after the helper is terminated mid-turn', async () => {
        const { node, stateDir, sandbox } = prepare();
        try {
          const launch = sandbox.buildLaunchSpec(node, [
            '-e',
            "process.stdout.write('ready'); setInterval(() => {}, 1000);",
          ]);
          const child = spawn(launch.command, [...launch.args], {
            cwd: launch.cwd,
            env: launch.env,
            stdio: ['pipe', 'pipe', 'ignore'],
          });
          const exited = new Promise((resolve) => child.once('exit', resolve));
          await new Promise<void>((resolve, reject) => {
            child.stdout.once('data', () => resolve());
            child.once('exit', () => reject(new Error('helper exited before the child ran')));
          });
          expect(appContainerAces(node)).toBe(1);
          child.kill('SIGKILL');
          await exited;
          expect(appContainerAces(node)).toBe(1);
        } finally {
          sandbox.cleanup();
        }
        expect(appContainerAces(node)).toBe(0);
        expect(appContainerAces(stateDir)).toBe(0);
      }, 30_000);
    },
  );

  it('leaves host credential files untouched and removes canonical paths from context', () => {
    const { root, projectDir, runtimeDir, pm } = setupProject();
    pm.close();
    const home = path.join(root, 'host-home');
    const config = path.join(home, '.codex');
    const secretTarget = path.join(config, 'auth.json');
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(secretTarget, 'private-value');

    const sandbox = prepareProviderSandbox({
      runtimeDir,
      projectDir,
      sessionId: 'sandbox-test',
      provider: 'codex',
      projectSummary: { projectId: 'proj-cli', projectDir, runtimeDir },
      shotsSummary: {
        assets: [{ assetId: 'asset-01', locator: path.join(root, 'private-original.mp4') }],
      },
      passProviderAuthEnv: true,
      osSandboxMode: 'disabled',
      allowLiveExecution: false,
      hostEnv: { HOME: home, CODEX_HOME: config, PATH: '/usr/bin:/bin' },
    });

    try {
      const launch = sandbox.buildLaunchSpec(process.execPath, ['-e', '']);
      expect(launch.env['HOME']).not.toBe(home);
      expect(launch.cwd).not.toBe(projectDir);
      expect(JSON.stringify(launch)).not.toContain(projectDir);
      expect(JSON.stringify(launch)).not.toContain(secretTarget);
      expect(fs.readdirSync(sandbox.containerConfigDir)).toEqual([]);
      expect(fs.readFileSync(secretTarget, 'utf8')).toBe('private-value');
      expect(launch.networkEgressRestricted).toBe(false);
    } finally {
      sandbox.cleanup();
    }
  });

  it('fails closed for live providers until runtime execution uses the restricted Docker gateway', () => {
    const { root, projectDir, runtimeDir, pm } = setupProject();
    pm.close();
    expect(() =>
      prepareProviderSandbox({
        runtimeDir,
        projectDir,
        sessionId: 'live-network-denial-test',
        provider: 'codex',
        projectSummary: { projectId: 'proj-cli' },
        shotsSummary: { assets: [] },
        passProviderAuthEnv: true,
        osSandboxMode: 'required',
        allowLiveExecution: true,
        hostEnv: { PATH: '/usr/bin:/bin', HOME: path.join(root, 'host-home') },
      }),
    ).toThrow(/destination-restricted Docker gateway harness/);
  });

  it('never forwards an API key with a native sign-in profile', () => {
    const { root, projectDir, runtimeDir, pm } = setupProject();
    pm.close();
    for (const provider of ['codex', 'claude'] as const) {
      expect(() =>
        prepareProviderSandbox({
          runtimeDir,
          projectDir,
          sessionId: 'native-profile-test',
          provider,
          projectSummary: {},
          shotsSummary: {},
          passProviderAuthEnv: true,
          osSandboxMode: 'disabled',
          allowLiveExecution: true,
          dockerRuntime: {
            networkId: 'a'.repeat(64),
            gatewayIpv4: '10.0.0.2',
            imageId: `sha256:${'b'.repeat(64)}`,
            profileVolumes: { [provider]: `kator-${provider}-profile` },
          },
          hostEnv: { PATH: '/usr/bin:/bin', HOME: path.join(root, 'host-home') },
        }),
      ).toThrow(/never forwards a provider API key/);
    }
  });

  it('does not chmod or remove an external sentinel reached through a sandbox symlink during cleanup', () => {
    const { root, projectDir, runtimeDir, pm } = setupProject();
    pm.close();
    const sentinelDir = path.join(root, 'outside-sandbox');
    const sentinel = path.join(sentinelDir, 'sentinel.txt');
    fs.mkdirSync(sentinelDir, { mode: 0o700 });
    fs.writeFileSync(sentinel, 'outside sentinel', { mode: 0o400 });

    const sandbox = prepareProviderSandbox({
      runtimeDir,
      projectDir,
      sessionId: 'symlink-cleanup-test',
      provider: 'codex',
      projectSummary: { projectId: 'proj-cli' },
      shotsSummary: { assets: [] },
      passProviderAuthEnv: false,
      osSandboxMode: 'disabled',
      allowLiveExecution: false,
      hostEnv: { PATH: '/usr/bin:/bin', HOME: path.join(root, 'host-home') },
    });
    // A junction needs no privilege on Windows; linking a file does.
    fs.symlinkSync(sentinelDir, path.join(sandbox.hostRootDir, 'external-folder'), 'junction');
    if (process.platform !== 'win32') {
      fs.symlinkSync(sentinel, path.join(sandbox.hostRootDir, 'external-sentinel'));
    }
    const originalMode = fs.statSync(sentinel).mode & 0o777;

    sandbox.cleanup();

    expect(fs.readFileSync(sentinel, 'utf8')).toBe('outside sentinel');
    expect(fs.statSync(sentinel).mode & 0o777).toBe(originalMode);
    expect(fs.existsSync(sandbox.hostRootDir)).toBe(false);
  });

  it('blocks live Codex/Claude CLI execution without explicit authorization and scrubs child secrets', () => {
    const { pm } = setupProject();
    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        policy: {
          allowLiveExecution: false,
          codexExecutablePath: '/usr/bin/true',
          allowHermeticTestExecutables: false,
        },
      });

      expect(() =>
        sm.startSession({
          provider: 'codex',
          model: 'gpt-5-mini',
          prompt: 'Edit',
          consentGranted: true,
        }),
      ).toThrow(/explicit runtime authorization/);

      expect(() =>
        sm.startSession({
          provider: 'claude',
          model: 'sonnet',
          prompt: 'Edit',
          consentGranted: true,
        }),
      ).toThrow(/explicit runtime authorization/);

      const fakeEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        HOME: '/home/tester',
        GITHUB_TOKEN: 'ghp_supersecret123456',
        GH_TOKEN: 'gho_anothersecret',
        AWS_SECRET_ACCESS_KEY: 'aws_secret_value',
        OPENAI_API_KEY: 'sk-openai-test-value',
        ANTHROPIC_API_KEY: 'sk-ant-test-value',
        KATOR_CAPABILITY: createDefaultServerConfig().capabilityToken,
      };

      const codexEnv = buildScrubbedProviderEnv('codex', true, fakeEnv);
      expect(codexEnv['OPENAI_API_KEY']).toBe('sk-openai-test-value');
      expect(codexEnv['ANTHROPIC_API_KEY']).toBeUndefined();
      expect(codexEnv['GITHUB_TOKEN']).toBeUndefined();
      expect(codexEnv['GH_TOKEN']).toBeUndefined();
      expect(codexEnv['AWS_SECRET_ACCESS_KEY']).toBeUndefined();
      expect(codexEnv['KATOR_CAPABILITY']).toBeUndefined();

      const claudeEnv = buildScrubbedProviderEnv('claude', true, fakeEnv);
      expect(claudeEnv['ANTHROPIC_API_KEY']).toBe('sk-ant-test-value');
      expect(claudeEnv['OPENAI_API_KEY']).toBeUndefined();
      expect(claudeEnv['GITHUB_TOKEN']).toBeUndefined();

      const noAuthEnv = buildScrubbedProviderEnv('codex', false, fakeEnv);
      expect(noAuthEnv['OPENAI_API_KEY']).toBeUndefined();
    } finally {
      pm.close();
    }
  });

  it('runs native Codex and Claude conversations over Kator tools with permission gating, staging and native resume', async () => {
    const { root, pm } = setupProject();
    const codexLog = path.join(root, 'codex-log.jsonl');
    const claudeLog = path.join(root, 'claude-log.jsonl');
    const codexStub = path.join(root, 'fake-codex.mjs');
    const claudeStub = path.join(root, 'fake-claude.mjs');
    const trim = (ticks: string) => ({
      kind: 'trim',
      clipId: 'clip-01',
      sourceIn: { ticks: '0', rateNumerator: 30000, rateDenominator: 1001 },
      sourceOut: { ticks, rateNumerator: 30000, rateDenominator: 1001 },
    });

    // Codex App Server fake: JSON-RPC over stdio. A new thread stages one proposal; a resumed
    // thread only reads the summary.
    writeExecutableStub(
      codexStub,
      `
import fs from 'node:fs';
import readline from 'node:readline';
const log = (entry) => fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify(entry) + '\\n');
log({ argv: process.argv.slice(2), envKeys: Object.keys(process.env) });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
let thread = null;
let resumed = false;
let turn = null;
const plan = [];
const next = () => {
  const step = plan.shift();
  if (step) return send({ id: step.id, method: 'item/tool/call', params: { threadId: thread, turnId: turn, callId: step.id, tool: step.tool, arguments: step.args } });
  send({ method: 'item/agentMessage/delta', params: { delta: 'Done.' } });
  send({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Done.' } } });
  if (!resumed) send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 210, outputTokens: 48 } } } });
  else {
    // Thread totals include the first turn (210 in, 48 out); each update also names its request.
    send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 1210, cachedInputTokens: 800, outputTokens: 58 }, last: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 10 } } } });
    send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: { inputTokens: 2410, cachedInputTokens: 1900, outputTokens: 70 }, last: { inputTokens: 1200, cachedInputTokens: 1100, outputTokens: 12 } } } });
  }
  send({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed' } } });
};
for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  log({ in: message });
  if (message.method === 'initialize') send({ id: message.id, result: {} });
  else if (message.method === 'account/read') send({ id: message.id, result: { account: { type: 'chatgpt' } } });
  else if (message.method === 'thread/start') { thread = 'codex-thread-99'; send({ id: message.id, result: { thread: { id: thread } } }); }
  else if (message.method === 'thread/resume') { thread = message.params.threadId; resumed = true; send({ id: message.id, result: { thread: { id: thread } } }); }
  else if (message.method === 'turn/start') {
    turn = 'turn-' + (resumed ? 'resumed' : 'first');
    send({ id: message.id, result: { turn: { id: turn } } });
    plan.push({ id: 'call-1', tool: 'get_revision', args: {} });
    if (!resumed) plan.push({ id: 'call-ui', tool: 'ui_seek', args: { seconds: 1 } });
    if (!resumed) plan.push({ id: 'call-2', tool: 'propose_revision', args: { summary: 'Codex trim clip-01 to 21 frames', commands: [${JSON.stringify(trim('21'))}] } });
    next();
  } else if (message.id !== undefined && !message.method) next();
}
`,
    );

    // Claude Code fake: stream-json on stdio, and an MCP client over the configured relay. A
    // new session stages one proposal and reports no usage, so usage must stay unavailable rather
    // than zero. A resumed session only reads the summary and reports usage with cached tokens.
    writeExecutableStub(
      claudeStub,
      `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
const argv = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify(entry) + '\\n');
log({ argv, envKeys: Object.keys(process.env), env: { ENABLE_TOOL_SEARCH: process.env.ENABLE_TOOL_SEARCH } });
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const resumed = flag('--resume');
const session = resumed ?? flag('--session-id');
const server = JSON.parse(flag('--mcp-config')).mcpServers.kator;
const mcp = spawn(process.execPath, server.args, { stdio: ['pipe', 'pipe', 'ignore'] });
const replies = readline.createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
let id = 0;
const rpc = async (method, params) => {
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\\n');
  return JSON.parse((await replies.next()).value);
};
const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const user = JSON.parse((await input.next()).value);
log({ user });
await rpc('initialize', { protocolVersion: '2025-06-18' });
log({ tools: (await rpc('tools/list', {})).result.tools.map((tool) => tool.name) });
log({ call: await rpc('tools/call', { name: 'get_revision', arguments: {} }) });
if (!resumed) {
  log({ call: await rpc('tools/call', { name: 'ui_seek', arguments: { seconds: 1 } }) });
  log({ call: await rpc('tools/call', { name: 'propose_revision', arguments: { summary: 'Claude trim clip-01 to 24 frames', commands: [${JSON.stringify(trim('24'))}] } }) });
  log({ call: await rpc('tools/call', { name: 'Bash', arguments: { command: 'id' } }) });
}
mcp.stdin.end();
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: session }));
console.log(JSON.stringify({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done.' } } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: session, ...(resumed ? { usage: { input_tokens: 6, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 } } : {}) }));
await input.next();
`,
    );

    let server: Awaited<ReturnType<typeof startLocalServer>> | undefined;
    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        providerCatalog: [
          {
            provider: 'codex',
            models: [
              {
                id: 'gpt-test',
                label: 'GPT Test',
                isDefault: true,
                defaultReasoningEffort: 'low',
                reasoningEfforts: [
                  { id: 'low', label: 'Low' },
                  { id: 'high', label: 'High' },
                ],
              },
            ],
          },
        ],
        policy: {
          allowLiveExecution: false,
          codexExecutablePath: codexStub,
          claudeExecutablePath: claudeStub,
          codexReasoningEffort: 'low',
          claudeReasoningEffort: 'medium',
          passProviderAuthEnv: false,
          osSandboxMode: 'disabled',
          allowHermeticTestExecutables: true,
          maxTurnsPerProvider: 2,
        },
      });
      const token = 'offline-provider-test-token';
      server = await startLocalServer(createDefaultServerConfig(0, token), {
        projectManager: pm,
        sessionManager: sm,
      });
      const base = `${server.url}/api/projects/proj-cli`;
      const post = (route: string, body: unknown) =>
        fetch(`${base}${route}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const clientId = 'fixture-editor-window';
      const get = (route: string) =>
        fetch(`${base}${route}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(2000),
        });
      expect(await (await get('')).json()).toMatchObject({
        availableProviders: ['codex', 'claude'],
        providerCatalog: [
          {
            provider: 'codex',
            models: [{ id: 'gpt-test', label: 'GPT Test', defaultReasoningEffort: 'low' }],
          },
        ],
      });
      expect((await post('/ui-clients', { clientId })).ok).toBe(true);
      const seek = async () => {
        const response = await get(`/ui-clients/${clientId}/commands`);
        expect(response.ok).toBe(true);
        const { commands } = (await response.json()) as { commands: UiCommandEnvelope[] };
        expect(commands).toHaveLength(1);
        const command = commands[0]!;
        expect(command).toMatchObject({ clientId, command: { tool: 'seek', seconds: 1 } });
        expect(
          (
            await post(`/ui-clients/${clientId}/commands/${command.commandId}/result`, {
              result: { ok: true, state: { seconds: 1 } },
            })
          ).ok,
        ).toBe(true);
      };
      const permit = async (sessionId: string) => {
        const permission = await vi.waitFor(() => {
          const pending = pm.store.listPendingPermissionsForSession(sessionId)[0];
          if (!pending) throw new Error('Provider has not requested edit permission');
          return pending;
        });
        expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
        expect(
          (await post(`/permissions/${permission.permissionId}`, { approved: true })).status,
        ).toBe(200);
      };

      const codexRequest = {
        provider: 'codex',
        model: 'gpt-test',
        reasoningEffort: 'high',
        prompt: 'Trim clip-01',
        uiClientId: clientId,
        consentGranted: true,
      };
      expect((await post('/sessions', { ...codexRequest, consentGranted: false })).status).toBe(
        403,
      );
      const startedCodex = await post('/sessions', codexRequest);
      expect(startedCodex.status).toBe(201);
      const codexSess = (await startedCodex.json()) as { sessionId: string };
      await seek();
      await permit(codexSess.sessionId);
      const codexDone = await sm.waitForSessionSettled(codexSess.sessionId);
      expect(codexDone.status).toBe('completed');
      expect(codexDone.threadId).toBe('codex-thread-99');
      expect(codexDone.reasoningEffort).toBe('high');
      expect(codexDone.providerResumable).toBe(true);
      expect(codexDone.usage.available).toBe(true);
      expect(codexDone.usage.inputTokens).toBe(210);

      const codexEntries = fs
        .readFileSync(codexLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, any>);
      const codexArgv = codexEntries[0]!['argv'] as string[];
      expect(codexArgv).toContain('app-server');
      expect(codexArgv).toContain('--stdio');
      for (const feature of ['shell_tool', 'unified_exec', 'apps']) {
        expect(codexArgv.join(' ')).toContain(`--disable ${feature}`);
      }
      const threadStart = codexEntries.find((entry) => entry['in']?.method === 'thread/start');
      expect(threadStart!['in'].params).toMatchObject({
        sandbox: 'read-only',
        approvalPolicy: 'never',
        allowProviderModelFallback: false,
      });
      expect(
        (threadStart!['in'].params.dynamicTools as { name: string }[]).map((tool) => tool.name),
      ).toEqual([
        'export_sequence',
        'get_project_summary',
        'get_revision',
        'get_capabilities',
        'get_production_guide',
        'list_checkpoints',
        'get_local_tasks',
        'list_audio_tracks',
        'select_audio_track',
        'list_voices',
        'detect_silences',
        'find_beats',
        'list_assets',
        'list_sound_effects',
        'list_music_tracks',
        'make_clip',
        'make_motion_sequence',
        'make_speech',
        'dub_clip',
        'get_clip_page',
        'sample_ocr',
        'translate_captions',
        'list_subtitle_streams',
        'list_transcripts',
        'get_captions',
        'get_transcript',
        'extract_subtitles',
        'transcribe_asset',
        'ocr_subtitles',
        'find_shots',
        'get_contact_sheet',
        'get_edit_frames',
        'propose_revision',
        'assemble_rough_cut',
        'ui_seek',
        'ui_select_clip',
        'ui_select_media',
        'ui_open_tab',
        'install_local_model',
      ]);
      const turnStart = codexEntries.find((entry) => entry['in']?.method === 'turn/start');
      expect(turnStart!['in'].params).toMatchObject({ model: 'gpt-test', effort: 'high' });
      const toolReplies = codexEntries.filter(
        (entry) => entry['in'] && entry['in'].id !== undefined && !entry['in'].method,
      );
      expect(toolReplies.map((entry) => entry['in'].result.success)).toEqual([true, true, true]);
      expect(JSON.stringify(toolReplies[0])).toContain('rev-0001');
      expect(JSON.stringify(toolReplies)).not.toContain('checkpoints');
      expect(JSON.stringify(toolReplies)).not.toContain(pm.projectDir);

      // Native resume continues the same thread without staging.
      sm.resumeSession(codexSess.sessionId, { prompt: 'Continue', consentGranted: true });
      const codexResumed = await sm.waitForSessionSettled(codexSess.sessionId);
      expect(codexResumed.status).toBe('completed');
      expect(codexResumed.threadId).toBe('codex-thread-99');
      // This turn only, not the thread's running total, with the cached part reported.
      expect(codexResumed.usage.inputTokens).toBe(2200);
      expect(codexResumed.usage.cachedInputTokens).toBe(1900);
      expect(codexResumed.usage.outputTokens).toBe(22);
      expect(
        fs
          .readFileSync(codexLog, 'utf8')
          .split('\n')
          .filter((line) => line.includes('"thread/resume"')),
      ).toHaveLength(1);

      const startedClaude = await post('/sessions', {
        provider: 'claude',
        model: 'claude-test',
        reasoningEffort: 'max',
        prompt: 'Trim clip-01',
        uiClientId: clientId,
        consentGranted: true,
      });
      expect(startedClaude.status).toBe(201);
      const claudeSess = (await startedClaude.json()) as { sessionId: string };
      await seek();
      await permit(claudeSess.sessionId);
      const claudeDone = await sm.waitForSessionSettled(claudeSess.sessionId);
      expect(claudeDone.status).toBe('completed');
      expect(claudeDone.threadId).toMatch(/^[0-9a-f-]{36}$/);
      expect(claudeDone.reasoningEffort).toBe('max');
      expect(claudeDone.providerResumable).toBe(true);
      // Unavailable metrics remain available=false, null (not fabricated zero)
      expect(claudeDone.usage.available).toBe(false);
      expect(claudeDone.usage.inputTokens).toBeNull();

      const claudeEntries = fs
        .readFileSync(claudeLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, any>);
      const claudeArgv = claudeEntries[0]!['argv'] as string[];
      expect(claudeArgv[claudeArgv.indexOf('--tools') + 1]).toBe('');
      expect(claudeArgv).toContain('--strict-mcp-config');
      expect(claudeArgv).not.toContain('--bare');
      expect(claudeArgv[claudeArgv.indexOf('--permission-mode') + 1]).toBe('dontAsk');
      expect(claudeArgv[claudeArgv.indexOf('--effort') + 1]).toBe('max');
      expect(claudeArgv[claudeArgv.indexOf('--session-id') + 1]).toBe(claudeDone.threadId);
      expect(claudeEntries[0]!['env']).toEqual({ ENABLE_TOOL_SEARCH: 'false' });
      expect(claudeEntries[0]!['envKeys']).not.toContain('ANTHROPIC_API_KEY');
      expect(claudeEntries.find((entry) => entry['tools'])!['tools']).toEqual([
        'export_sequence',
        'get_project_summary',
        'get_revision',
        'get_capabilities',
        'get_production_guide',
        'list_checkpoints',
        'get_local_tasks',
        'list_audio_tracks',
        'select_audio_track',
        'list_voices',
        'detect_silences',
        'find_beats',
        'list_assets',
        'list_sound_effects',
        'list_music_tracks',
        'make_clip',
        'make_motion_sequence',
        'make_speech',
        'dub_clip',
        'get_clip_page',
        'sample_ocr',
        'translate_captions',
        'list_subtitle_streams',
        'list_transcripts',
        'get_captions',
        'get_transcript',
        'extract_subtitles',
        'transcribe_asset',
        'ocr_subtitles',
        'find_shots',
        'get_contact_sheet',
        'get_edit_frames',
        'propose_revision',
        'assemble_rough_cut',
        'ui_seek',
        'ui_select_clip',
        'ui_select_media',
        'ui_open_tab',
        'install_local_model',
      ]);
      const calls = claudeEntries.filter((entry) => entry['call']).map((entry) => entry['call']);
      expect(calls.map((call) => call.result.isError)).toEqual([false, false, false, true]);
      expect(JSON.stringify(calls[0])).toContain('rev-0001');
      expect(JSON.stringify(calls)).not.toContain('checkpoints');
      expect(JSON.stringify(calls)).not.toContain(pm.projectDir);

      sm.resumeSession(claudeSess.sessionId, { prompt: 'Continue', consentGranted: true });
      const claudeResumed = await sm.waitForSessionSettled(claudeSess.sessionId);
      expect(claudeResumed.status).toBe('completed');
      expect(claudeResumed.threadId).toBe(claudeDone.threadId);
      // Cached prompt tokens count as input.
      expect(claudeResumed.usage.inputTokens).toBe(1106);
      expect(claudeResumed.usage.cachedInputTokens).toBe(1000);
      expect(claudeResumed.usage.outputTokens).toBe(20);
      const resumedArgv = fs
        .readFileSync(claudeLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, any>)
        .filter((entry) => entry['argv'])
        .at(-1)!['argv'] as string[];
      expect(resumedArgv[resumedArgv.indexOf('--resume') + 1]).toBe(claudeDone.threadId);
      expect(resumedArgv[resumedArgv.indexOf('--effort') + 1]).toBe('max');

      for (const [provider, sessionId] of [
        ['codex', codexSess.sessionId],
        ['claude', claudeSess.sessionId],
      ]) {
        const fresh = await post('/sessions', { ...codexRequest, provider });
        expect(fresh.status).toBe(403);
        expect(await fresh.json()).toMatchObject({ error: 'PERMISSION_DENIED' });
        const resume = await post(`/sessions/${sessionId}/resume`, {
          prompt: 'Again',
          consentGranted: true,
        });
        expect(resume.status).toBe(403);
      }
      // Each new conversation staged exactly one proposal; nothing applied before approval.
      const proposals = pm.store.listProposals('proj-cli');
      expect(proposals.length).toBe(2);
      expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
      const codexProp = proposals.find((p) => p.sessionId === codexSess.sessionId);
      expect(codexProp?.status).toBe('reviewable');
      const applied = await post(`/proposals/${codexProp?.proposalId}/approve`, {
        baseRevision: 'rev-0001',
      });
      expect(applied.status).toBe(200);
      expect(pm.readState().metadata.activeRevision).toBe('rev-0002');
      expect(pm.verifyOriginalsIntegrity()).toEqual({ ok: true, checkedCount: 1 });
    } finally {
      await server?.close();
      pm.close();
    }
  }, 30_000);

  it('refuses to stage when the user declines the permission prompt', async () => {
    const { root, pm } = setupProject();
    const claudeStub = path.join(root, 'fake-claude-decline.mjs');
    const declineLog = path.join(root, 'decline.jsonl');
    writeExecutableStub(
      claudeStub,
      `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
const argv = process.argv.slice(2);
const session = argv[argv.indexOf('--session-id') + 1];
const server = JSON.parse(argv[argv.indexOf('--mcp-config') + 1]).mcpServers.kator;
const mcp = spawn(process.execPath, server.args, { stdio: ['pipe', 'pipe', 'ignore'] });
const replies = readline.createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
const input = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
await input.next();
mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_revision', arguments: { summary: 'Trim', commands: [{ kind: 'trim', clipId: 'clip-01', sourceIn: { ticks: '0', rateNumerator: 30000, rateDenominator: 1001 }, sourceOut: { ticks: '10', rateNumerator: 30000, rateDenominator: 1001 } }] } } }) + '\\n');
fs.writeFileSync(${JSON.stringify(declineLog)}, (await replies.next()).value);
mcp.stdin.end();
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Not staged.', session_id: session }));
await input.next();
`,
    );
    try {
      const sm = new SessionManager(pm, {
        adapters: [new ClaudeCliAdapter()],
        policy: {
          allowLiveExecution: false,
          claudeExecutablePath: claudeStub,
          osSandboxMode: 'disabled',
          allowHermeticTestExecutables: true,
        },
      });
      const sess = sm.startSession({
        provider: 'claude',
        model: 'claude-test',
        prompt: 'Trim',
        consentGranted: true,
      });
      for (let i = 0; i < 200; i += 1) {
        const requested = sm
          .getSessionSnapshot(sess.sessionId)
          .events.find((event) => event.type === 'permission.requested');
        if (requested) {
          sm.resolvePermission(String(requested.payload['permissionId']), false);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const done = await sm.waitForSessionSettled(sess.sessionId);
      expect(done.status).toBe('completed');
      expect(JSON.parse(fs.readFileSync(declineLog, 'utf8')).result.isError).toBe(true);
      expect(pm.store.listProposals('proj-cli')).toHaveLength(0);
      expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
    } finally {
      pm.close();
    }
  });

  it('kills detached CLI child AND spawned grandchildren cleanly on cancellation and blocks unsafe CLI tools', async () => {
    const { root, pm } = setupProject();
    const grandchildPidFile = path.join(root, 'grandchild.pid');
    const hangingStub = path.join(root, 'hanging-claude.mjs');
    const unsafeStub = path.join(root, 'unsafe-codex.mjs');

    writeExecutableStub(
      hangingStub,
      `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(gc.pid));
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'hang-1' }));
setInterval(() => {}, 1000);
`,
    );

    writeExecutableStub(
      unsafeStub,
      `
console.log(JSON.stringify({ method: 'item/started', params: { item: { type: 'commandExecution', command: 'rm -rf .' } } }));
`,
    );

    let server: Awaited<ReturnType<typeof startLocalServer>> | undefined;
    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        policy: {
          allowLiveExecution: false,
          claudeExecutablePath: hangingStub,
          codexExecutablePath: unsafeStub,
          osSandboxMode: 'disabled',
          allowHermeticTestExecutables: true,
        },
      });

      // Disallowed shell item emitted by stub is rejected cleanly
      const badCodex = sm.startSession({
        provider: 'codex',
        model: 'gpt-5-mini',
        prompt: 'Bad',
        consentGranted: true,
      });
      const badDone = await sm.waitForSessionSettled(badCodex.sessionId);
      expect(badDone.status).toBe('failed');
      expect(badDone.errorCode).toBe('PERMISSION_DENIED');

      // Mid-execution cancellation kills both CLI child AND spawned grandchild process
      const hangSess = sm.startSession({
        provider: 'claude',
        model: 'sonnet',
        prompt: 'Hang',
        consentGranted: true,
      });

      for (let i = 0; i < 40; i += 1) {
        if (fs.existsSync(grandchildPidFile)) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(fs.existsSync(grandchildPidFile)).toBe(true);
      const gcPid = Number(fs.readFileSync(grandchildPidFile, 'utf8'));
      expect(Number.isInteger(gcPid) && gcPid > 0).toBe(true);

      const token = 'offline-cancel-test-token';
      server = await startLocalServer(createDefaultServerConfig(0, token), {
        projectManager: pm,
        sessionManager: sm,
      });
      const cancelled = await fetch(
        `${server.url}/api/projects/proj-cli/sessions/${hangSess.sessionId}/cancel`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
        },
      );
      expect(cancelled.status).toBe(200);
      const cancelOut = (await cancelled.json()) as Awaited<
        ReturnType<SessionManager['cancelSession']>
      >;
      expect(cancelOut.session.status).toBe('cancelled');
      expect(cancelOut.orphanRemaining).toBe(false);

      // Verify grandchild PID no longer exists
      expect(() => process.kill(gcPid, 0)).toThrow();
      expect(pm.readState().metadata.activeRevision).toBe('rev-0001');

      // Schema version > 1 fails closed on open
      const metaPath = path.join(pm.projectDir, 'project.json');
      const curMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(metaPath, JSON.stringify({ ...curMeta, schemaVersion: 99 }, null, 2));
      expect(() => ProjectManager.open(pm.projectDir, path.join(root, 'runtime-2'))).toThrow(
        /UNSUPPORTED_SCHEMA_VERSION|unsupported project schemaVersion/i,
      );
    } finally {
      await server?.close();
      pm.close();
    }
  });

  it('bounds provider wall time and output, preserving project state when cancellation races a stream failure', async () => {
    const { root, pm } = setupProject();
    const timeoutStub = path.join(root, 'timeout-claude.mjs');
    const noisyStub = path.join(root, 'noisy-claude.mjs');
    const noisyMarker = path.join(root, 'noisy.started');
    writeExecutableStub(timeoutStub, `setInterval(() => {}, 1000);`);
    writeExecutableStub(
      noisyStub,
      `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(noisyMarker)}, 'started');
process.stdout.write('x'.repeat(1024));
setInterval(() => {}, 1000);
`,
    );

    try {
      const policy = {
        allowLiveExecution: false,
        claudeExecutablePath: timeoutStub,
        osSandboxMode: 'disabled' as const,
        allowHermeticTestExecutables: true,
        executionTimeoutMs: 100,
        maxStdoutBytes: 128,
        maxStderrBytes: 64,
        maxLineBytes: 96,
      };
      const timeoutManager = new SessionManager(pm, {
        adapters: [new ClaudeCliAdapter()],
        policy,
      });
      const timed = timeoutManager.startSession({
        provider: 'claude',
        model: 'sonnet-test',
        prompt: 'Timeout test',
        consentGranted: true,
      });
      const timedDone = await timeoutManager.waitForSessionSettled(timed.sessionId);
      expect(timedDone.status).toBe('failed');
      expect(timedDone.errorCode).toBe('PROVIDER_UNAVAILABLE');
      expect(timedDone.errorMessage).toBe('It timed out after 1 second.');

      const noisyManager = new SessionManager(pm, {
        adapters: [new ClaudeCliAdapter()],
        policy: { ...policy, claudeExecutablePath: noisyStub, executionTimeoutMs: 5000 },
      });
      const noisy = noisyManager.startSession({
        provider: 'claude',
        model: 'sonnet-test',
        prompt: 'Output limit test',
        consentGranted: true,
      });
      const noisyDone = await noisyManager.waitForSessionSettled(noisy.sessionId);
      expect(noisyDone.status).toBe('failed');
      expect(noisyDone.errorCode).toBe('PROVIDER_UNAVAILABLE');
      expect(noisyDone.errorMessage).toContain('stdout exceeded');

      fs.rmSync(noisyMarker, { force: true });
      const raceManager = new SessionManager(pm, {
        adapters: [new ClaudeCliAdapter()],
        policy: { ...policy, claudeExecutablePath: noisyStub, executionTimeoutMs: 5000 },
      });
      const race = raceManager.startSession({
        provider: 'claude',
        model: 'sonnet-test',
        prompt: 'Cancel while output limit is exceeded',
        consentGranted: true,
      });
      for (let i = 0; i < 100 && !fs.existsSync(noisyMarker); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(fs.existsSync(noisyMarker)).toBe(true);
      const cancellation = raceManager.cancelSession(race.sessionId);
      const [cancelResult, settled] = await Promise.all([
        cancellation,
        raceManager.waitForSessionSettled(race.sessionId),
      ]);
      expect(['cancelled', 'failed']).toContain(settled.status);
      expect(cancelResult.orphanRemaining).toBe(false);
      expect(pm.store.listProposals('proj-cli')).toHaveLength(0);
      expect(pm.readState().metadata.activeRevision).toBe('rev-0001');
      expect(pm.verifyOriginalsIntegrity()).toEqual({ ok: true, checkedCount: 1 });
    } finally {
      pm.close();
    }
  });
});
