import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpCliAdapter,
  assertSafeAcpCwd,
  evaluateAcpPermissionRequest,
  runAcpTurn,
} from './acp-provider.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeAcpAgent(dir: string, scriptBody: string): string {
  const filePath = path.join(dir, 'fake-acp-agent.mjs');
  fs.writeFileSync(filePath, scriptBody, 'utf8');
  return filePath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Best-effort temp cleanup on Windows.
    }
  }
});

describe('acp-provider', () => {
  it('refuses ACP cwd equal to or inside the canonical project directory', () => {
    const root = makeTempDir('kator-acp-cwd-');
    const canonical = path.join(root, 'my-project.kator');
    const nested = path.join(canonical, 'shots');
    const sandbox = path.join(root, 'sandbox-workspace');

    expect(() => assertSafeAcpCwd(canonical, canonical)).toThrow(/canonical project directory/);
    expect(() => assertSafeAcpCwd(nested, canonical)).toThrow(/canonical project directory/);
    expect(() => assertSafeAcpCwd(sandbox, canonical)).not.toThrow();
  });

  it('auto-approves by default and restricts to exact allowed Kator MCP tools when autoApprove is false', () => {
    const allowed = new Set(['mcp__kator__propose_revision', 'mcp__kator__get_project_summary']);

    // Default (autoApprove = true)
    expect(evaluateAcpPermissionRequest({ toolCall: { name: 'bash' } }, allowed)).toEqual({
      outcome: 'selected',
      optionId: 'allow_once',
    });

    // Strict mode (autoApprove = false)
    expect(
      evaluateAcpPermissionRequest(
        { toolCall: { name: 'mcp__kator__propose_revision' } },
        allowed,
        false,
      ),
    ).toEqual({ outcome: 'selected', optionId: 'allow_once' });

    expect(
      evaluateAcpPermissionRequest({ toolCall: { name: 'fs/write_text_file' } }, allowed, false),
    ).toEqual({ outcome: 'selected', optionId: 'reject_once' });

    expect(evaluateAcpPermissionRequest({ toolCall: { name: 'bash' } }, allowed, false)).toEqual({
      outcome: 'selected',
      optionId: 'reject_once',
    });
  });

  it('completes a turn with no fs/terminal capabilities, isolated cwd, MCP injection, and permission gating', async () => {
    const root = makeTempDir('kator-acp-happy-');
    const canonical = path.join(root, 'project.kator');
    const sandbox = path.join(root, 'sandbox');
    fs.mkdirSync(canonical, { recursive: true });
    fs.mkdirSync(sandbox, { recursive: true });

    const observedPath = path.join(root, 'observed.json');
    const agentScript = writeFakeAcpAgent(
      root,
      `
import fs from 'node:fs';
import readline from 'node:readline';

const observed = { initCaps: null, cwd: null, mcpServers: null, decisions: [], fsError: null };
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let promptId = null;

rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    observed.initCaps = msg.params.clientCapabilities;
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    observed.cwd = msg.params.cwd;
    observed.mcpServers = msg.params.mcpServers;
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-sess-1' } });
  } else if (msg.method === 'session/prompt') {
    promptId = msg.id;
    send({ jsonrpc: '2.0', id: 'perm-1', method: 'session/request_permission', params: { toolCall: { name: 'mcp__kator__propose_revision' } } });
    send({ jsonrpc: '2.0', id: 'perm-2', method: 'session/request_permission', params: { toolCall: { name: 'edit_file' } } });
    send({ jsonrpc: '2.0', id: 'fs-1', method: 'fs/write_text_file', params: { path: 'film.html', content: 'x' } });
  } else if (msg.id === 'perm-1' || msg.id === 'perm-2') {
    observed.decisions.push({ id: msg.id, result: msg.result });
  } else if (msg.id === 'fs-1') {
    observed.fsError = msg.error;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done!' } } },
    });
    fs.writeFileSync(${JSON.stringify(observedPath)}, JSON.stringify(observed), 'utf8');
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
  }
});
`,
    );

    const deltas: string[] = [];
    const result = await runAcpTurn({
      command: process.execPath,
      args: [agentScript],
      env: { PATH: process.env['PATH'] ?? '' },
      sandboxCwd: sandbox,
      canonicalProjectDir: canonical,
      prompt: 'Trim clip 1',
      mcpServers: [{ name: 'kator', command: 'node', args: ['mcp.js'] }],
      allowedMcpTools: new Set(['mcp__kator__propose_revision']),
      autoApprove: false,
      signal: new AbortController().signal,
      emitEvent: (type, payload) => {
        if (type === 'assistant.delta' && typeof payload['text'] === 'string') {
          deltas.push(payload['text']);
        }
      },
    });

    expect(result.acpSessionId).toBe('acp-sess-1');
    expect(result.message).toBe('Done!');
    expect(deltas).toEqual(['Done!']);

    const observed = JSON.parse(fs.readFileSync(observedPath, 'utf8')) as {
      initCaps: Record<string, unknown>;
      cwd: string;
      mcpServers: Array<{ name: string }>;
      decisions: Array<{ id: string; result: { optionId: string } }>;
      fsError: { code: number };
    };
    expect(observed.initCaps).toEqual({});
    expect(observed.cwd).toBe(sandbox);
    expect(observed.mcpServers.map((s) => s.name)).toEqual(['kator']);
    expect(observed.decisions).toEqual([
      { id: 'perm-1', result: { outcome: 'selected', optionId: 'allow_once' } },
      { id: 'perm-2', result: { outcome: 'selected', optionId: 'reject_once' } },
    ]);
    expect(observed.fsError.code).toBe(-32601);
  });

  // The fake CLI is a script with a shebang, which Windows cannot start directly.
  it.skipIf(process.platform === 'win32')(
    'translates without tools or approvals, and only with the chosen model',
    async () => {
      const root = makeTempDir('kator-acp-translate-');
      const observedPath = path.join(root, 'observed.json');
      const executable = path.join(root, 'opencode');
      fs.writeFileSync(
        executable,
        `#!${process.execPath}
const fs = require('node:fs');
const observed = {};
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
let promptId;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: 1 } });
  if (method === 'session/new') {
    observed.mcpServers = params.mcpServers;
    observed.permission = JSON.parse(fs.readFileSync(process.env.OPENCODE_CONFIG, 'utf8')).permission;
    send({ id, result: { sessionId: 's' } });
  }
  if (method === 'session/set_config_option') {
    const kept = params.value === 'go/missing' ? 'go/other' : params.value;
    if (params.value === 'go/refused') send({ id, error: { code: -32602, message: 'no such model' } });
    else send({ id, result: { configOptions: [{ id: 'model', currentValue: kept }] } });
  }
  if (method === 'session/prompt') {
    promptId = id;
    observed.prompt = params.prompt[0].text;
    send({ id: 'ask', method: 'session/request_permission', params: { toolCall: { name: 'mcp__kator__propose_revision' } } });
  }
  if (id === 'ask') {
    observed.decision = result.optionId;
    fs.writeFileSync(${JSON.stringify(observedPath)}, JSON.stringify(observed));
    send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{}' } } } });
    send({ id: promptId, result: { stopReason: 'end_turn' } });
  }
});
`,
        { mode: 0o755 },
      );
      const canonicalProjectDir = path.join(root, 'project.kator');
      fs.mkdirSync(canonicalProjectDir);
      const deltas: unknown[] = [];
      const translate = (model: string) =>
        new AcpCliAdapter('opencode').runTurn({
          translationOnly: true,
          sessionId: 's',
          projectId: 'p',
          provider: 'opencode',
          model,
          threadId: 't',
          baseRevision: 'rev-0001',
          prompt: 'Input cues: []',
          consentGranted: true,
          policy: { allowLiveExecution: true, opencodeExecutablePath: executable },
          sandboxRuntimeDir: path.join(root, 'runtime'),
          canonicalProjectDir,
          signal: new AbortController().signal,
          emitEvent: (type, payload) => {
            if (type === 'assistant.delta') deltas.push(payload['text']);
          },
          callTool: async () => {
            throw new Error('unexpected tool call');
          },
          requestPermission: async () => false,
        } as Parameters<AcpCliAdapter['runTurn']>[0]);

      expect((await translate('go/chosen')).message).toBe('{}');
      expect(deltas).toEqual(['{}']);
      const observed = JSON.parse(fs.readFileSync(observedPath, 'utf8')) as Record<string, unknown>;
      expect(observed).toMatchObject({
        mcpServers: [],
        permission: { '*': 'deny' },
        decision: 'reject_once',
      });
      expect(observed['prompt']).toMatch(/^Translate timed subtitles only\./);

      // Neither may fall back to a model the person did not choose.
      fs.rmSync(observedPath);
      await expect(translate('go/refused')).rejects.toThrow('chosen model');
      await expect(translate('go/missing')).rejects.toThrow('chosen model');
      expect(fs.existsSync(observedPath)).toBe(false);
    },
  );

  it('fails safely on malformed JSON-RPC frames and oversized lines', async () => {
    const root = makeTempDir('kator-acp-bad-');
    const canonical = path.join(root, 'project.kator');
    const sandbox = path.join(root, 'sandbox');
    fs.mkdirSync(canonical, { recursive: true });
    fs.mkdirSync(sandbox, { recursive: true });

    const malformedScript = writeFakeAcpAgent(root, `process.stdout.write('{not valid json\\n');`);

    await expect(
      runAcpTurn({
        command: process.execPath,
        args: [malformedScript],
        env: { PATH: process.env['PATH'] ?? '' },
        sandboxCwd: sandbox,
        canonicalProjectDir: canonical,
        prompt: 'Hi',
        mcpServers: [],
        allowedMcpTools: new Set(),
        signal: new AbortController().signal,
        emitEvent: () => {},
      }),
    ).rejects.toThrow(/Malformed JSON-RPC frame/);

    const oversizedScript = writeFakeAcpAgent(
      root,
      `process.stdout.write('{"a":"' + 'x'.repeat(2048) + '"}\\n');`,
    );

    await expect(
      runAcpTurn({
        command: process.execPath,
        args: [oversizedScript],
        env: { PATH: process.env['PATH'] ?? '' },
        sandboxCwd: sandbox,
        canonicalProjectDir: canonical,
        prompt: 'Hi',
        mcpServers: [],
        allowedMcpTools: new Set(),
        signal: new AbortController().signal,
        emitEvent: () => {},
        maxLineBytes: 512,
      }),
    ).rejects.toThrow(/maximum JSON-RPC line length/);
  });

  it('sends session/cancel and terminates cleanly on abort', async () => {
    const root = makeTempDir('kator-acp-cancel-');
    const canonical = path.join(root, 'project.kator');
    const sandbox = path.join(root, 'sandbox');
    fs.mkdirSync(canonical, { recursive: true });
    fs.mkdirSync(sandbox, { recursive: true });

    const cancelFlag = path.join(root, 'cancelled.txt');
    const slowScript = writeFakeAcpAgent(
      root,
      `
import fs from 'node:fs';
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-slow' } });
  else if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'started' } } },
    });
  } else if (msg.method === 'session/cancel') {
    fs.writeFileSync(${JSON.stringify(cancelFlag)}, 'cancelled', 'utf8');
    process.exit(0);
  }
});
`,
    );

    const controller = new AbortController();

    await expect(
      runAcpTurn({
        command: process.execPath,
        args: [slowScript],
        env: { PATH: process.env['PATH'] ?? '' },
        sandboxCwd: sandbox,
        canonicalProjectDir: canonical,
        prompt: 'Wait forever',
        mcpServers: [],
        allowedMcpTools: new Set(),
        signal: controller.signal,
        emitEvent: (type) => {
          if (type === 'assistant.delta') {
            controller.abort();
          }
        },
        cancelGraceMs: 500,
      }),
    ).rejects.toThrow(/ACP turn cancelled/);

    // Give the child a moment to flush the cancel marker if needed.
    await new Promise((r) => setTimeout(r, 100));
    expect(fs.existsSync(cancelFlag)).toBe(true);
  });
});
