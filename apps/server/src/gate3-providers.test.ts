import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  ClaudeCliAdapter,
  CodexCliAdapter,
  ProjectManager,
  SessionManager,
  buildScrubbedProviderEnv,
  createDefaultServerConfig,
  sha256Hex,
} from './index.js';

const tempDirs: string[] = [];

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
  it('blocks live Codex/Claude CLI execution without explicit authorization and scrubs child secrets', () => {
    const { pm } = setupProject();
    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        policy: { allowLiveExecution: false },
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

  it('runs Codex and Claude CLI adapters identically over shared contracts with sandbox flags, permission gating, and unavailable usage reporting', async () => {
    const { root, pm } = setupProject();
    const codexLog = path.join(root, 'codex-args.json');
    const claudeLog = path.join(root, 'claude-args.json');
    const codexStub = path.join(root, 'fake-codex.mjs');
    const claudeStub = path.join(root, 'fake-claude.mjs');

    writeExecutableStub(
      codexStub,
      `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ argv: process.argv.slice(2), envKeys: Object.keys(process.env) }));
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const proposal = {
    summary: 'Codex trim clip-01 to 21 frames',
    commands: [{
      kind: 'trim',
      clipId: 'clip-01',
      sourceIn: { ticks: '0', rateNumerator: 30000, rateDenominator: 1001 },
      sourceOut: { ticks: '21', rateNumerator: 30000, rateDenominator: 1001 },
    }],
  };
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread-99' }));
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(proposal) } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 210, output_tokens: 48 } }));
});`,
    );

    // Intentionally omit usage in Claude stub to verify missing usage stays available=false (never 0)
    writeExecutableStub(
      claudeStub,
      `
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ argv: process.argv.slice(2), envKeys: Object.keys(process.env) }));
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const proposal = {
    summary: 'Claude trim clip-01 to 24 frames',
    commands: [{
      kind: 'trim',
      clipId: 'clip-01',
      sourceIn: { ticks: '0', rateNumerator: 30000, rateDenominator: 1001 },
      sourceOut: { ticks: '24', rateNumerator: 30000, rateDenominator: 1001 },
    }],
  };
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-sess-77' }));
  console.log(JSON.stringify({ type: 'result', structured_output: proposal }));
});`,
    );

    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        policy: {
          allowLiveExecution: false,
          codexExecutablePath: codexStub,
          claudeExecutablePath: claudeStub,
          passProviderAuthEnv: false,
        },
        autoApprovePermissions: true,
      });

      const codexSess = sm.startSession({
        provider: 'codex',
        model: 'gpt-5-mini',
        prompt: 'Trim clip-01',
        consentGranted: true,
      });
      const codexDone = await sm.waitForSessionSettled(codexSess.sessionId);
      expect(codexDone.status).toBe('completed');
      expect(codexDone.threadId).toBe('codex-thread-99');
      expect(codexDone.usage.available).toBe(true);
      expect(codexDone.usage.inputTokens).toBe(210);

      const codexInv = JSON.parse(fs.readFileSync(codexLog, 'utf8')) as {
        argv: string[];
        envKeys: string[];
      };
      expect(codexInv.argv).toContain('--sandbox');
      expect(codexInv.argv[codexInv.argv.indexOf('--sandbox') + 1]).toBe('read-only');
      expect(codexInv.argv).toContain('--ignore-user-config');
      expect(codexInv.argv).toContain('--ignore-rules');

      const claudeSess = sm.startSession({
        provider: 'claude',
        model: 'sonnet',
        prompt: 'Trim clip-01',
        consentGranted: true,
      });
      const claudeDone = await sm.waitForSessionSettled(claudeSess.sessionId);
      expect(claudeDone.status).toBe('completed');
      expect(claudeDone.threadId).toBe('claude-sess-77');
      // Unavailable metrics remain available=false, null (not fabricated zero)
      expect(claudeDone.usage.available).toBe(false);
      expect(claudeDone.usage.inputTokens).toBeNull();

      const claudeInv = JSON.parse(fs.readFileSync(claudeLog, 'utf8')) as { argv: string[] };
      expect(claudeInv.argv).toContain('--restricted');
      expect(claudeInv.argv).toContain('--strict-mcp-config');
      expect(claudeInv.argv).toContain('--no-session-persistence');
      expect(claudeInv.argv[claudeInv.argv.indexOf('--tools') + 1]).toBe('');

      const proposals = pm.store.listProposals('proj-cli');
      expect(proposals.length).toBe(2);
      const codexProp = proposals.find((p) => p.sessionId === codexSess.sessionId);
      expect(codexProp?.status).toBe('reviewable');
      const applied = await pm.approveProposal(String(codexProp?.proposalId), 'rev-0001');
      expect(applied.revisionId).toBe('rev-0002');
      expect(pm.verifyOriginalsIntegrity()).toEqual({ ok: true, checkedCount: 1 });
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
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'rm -rf .' } }));
`,
    );

    try {
      const sm = new SessionManager(pm, {
        adapters: [new CodexCliAdapter(), new ClaudeCliAdapter()],
        policy: {
          allowLiveExecution: false,
          claudeExecutablePath: hangingStub,
          codexExecutablePath: unsafeStub,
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

      const cancelOut = await sm.cancelSession(hangSess.sessionId);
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
      pm.close();
    }
  });
});
