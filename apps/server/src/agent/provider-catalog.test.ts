import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claudeModelCatalog,
  loadProviderCatalog,
  parseCodexModelList,
  probeCodexModelCatalog,
} from './provider-catalog.js';

vi.mock('node:child_process', async (original) => {
  const { withScriptSpawn } = await import('../test-support/script-spawn.js');
  return withScriptSpawn(await original());
});

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-catalog-'));
  tempDirs.push(dir);
  return dir;
}

function writeStub(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`, 'utf8');
  fs.chmodSync(file, 0o755);
  return file;
}

describe('provider model catalog', () => {
  it('maps the Codex App Server model/list result into models and reasoning levels', () => {
    const models = parseCodexModelList({
      data: [
        {
          id: 'gpt-6.3-astra',
          model: 'gpt-6.3-astra',
          displayName: 'GPT-6.3-Astra',
          description: 'Our most capable model.',
          hidden: false,
          isDefault: true,
          inputModalities: ['text', 'image', 'audio'],
          defaultReasoningEffort: 'low',
          supportedReasoningEfforts: [
            { reasoningEffort: 'low', description: 'Fast responses' },
            { reasoningEffort: 'high', description: 'Greater depth' },
            { reasoningEffort: 'persistent', description: 'Keep working' },
          ],
        },
        {
          id: 'legacy-hidden',
          displayName: 'Hidden Legacy',
          hidden: true,
        },
      ],
    });
    expect(models).toEqual([
      {
        id: 'gpt-6.3-astra',
        label: 'GPT-6.3-Astra',
        description: 'Our most capable model.',
        isDefault: true,
        hearsAudio: true,
        defaultReasoningEffort: 'low',
        reasoningEfforts: [
          { id: 'low', label: 'Low', description: 'Fast responses' },
          { id: 'high', label: 'High', description: 'Greater depth' },
          { id: 'persistent', label: 'Persistent', description: 'Keep working' },
        ],
      },
    ]);
    expect(parseCodexModelList({ data: 'not-a-list' })).toEqual([]);
  });

  it('lists only Claude models supported by the installed CLI version', () => {
    const current = claudeModelCatalog('2.1.348 (Claude Code)');
    expect(current.map((model) => model.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-fable-5-2',
      'claude-haiku-5-5',
    ]);
    expect(current[0]).toMatchObject({
      label: 'Claude Opus 5.5',
      isDefault: true,
      defaultReasoningEffort: 'medium',
    });
    expect(current[0]?.reasoningEfforts.map((option) => option.label)).toEqual([
      'Low',
      'Medium',
      'High',
      'Extra High',
      'Max',
    ]);
    expect(current[1]?.defaultReasoningEffort).toBe('high');
    expect(claudeModelCatalog('2.1.280').map((model) => model.id)).toEqual(['claude-opus-5-5']);
    expect(claudeModelCatalog('2.1.290').map((model) => model.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
    ]);
    expect(claudeModelCatalog(undefined)).toHaveLength(4);
  });

  it('probes the installed CLI through its own protocol without an API key', async () => {
    const dir = tempDir();
    const stub = writeStub(
      dir,
      'fake-codex.mjs',
      `
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: {} });
  else if (message.method === 'model/list') send({ id: message.id, result: { data: [{ id: 'gpt-test', displayName: 'GPT Test', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }] }] } });
}
`,
    );
    const env = {
      PATH: process.env['PATH'],
      HOME: dir,
      OPENAI_API_KEY: 'must-not-be-used',
    };
    const models = await probeCodexModelCatalog({ executable: stub, env, timeoutMs: 4000 });
    expect(models).toEqual([
      {
        id: 'gpt-test',
        label: 'GPT Test',
        isDefault: true,
        defaultReasoningEffort: 'medium',
        reasoningEfforts: [{ id: 'medium', label: 'Medium', description: 'Balanced' }],
      },
    ]);
  });

  it('offers no models when the installed CLI cannot be started', async () => {
    const dir = tempDir();
    const broken = path.join(dir, 'codex.exe');
    fs.writeFileSync(broken, 'not a program', { mode: 0o755 });
    expect(await probeCodexModelCatalog({ executable: broken, env: { HOME: dir } })).toEqual([]);
  });

  it('builds the catalog only for locally registered providers', async () => {
    const dir = tempDir();
    const codexStub = writeStub(
      dir,
      'codex',
      `
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: {} });
  else if (message.method === 'model/list') send({ id: message.id, result: { data: [{ id: 'gpt-test', displayName: 'GPT Test', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: 'Fast' }] }] } });
}
`,
    );
    const claudeStub = writeStub(
      dir,
      'claude',
      `if (process.argv.includes('--version')) process.stdout.write('2.1.348 (Claude Code)\\n');`,
    );
    const catalog = await loadProviderCatalog(
      {
        allowLiveExecution: true,
        osSandboxMode: 'required',
        passProviderAuthEnv: false,
        localProfiles: {
          codex: { kind: 'codex', configDir: dir },
          claude: { kind: 'claude', configDir: dir },
        },
        codexExecutablePath: codexStub,
        claudeExecutablePath: claudeStub,
      },
      { PATH: process.env['PATH'], HOME: dir, LANG: 'C.UTF-8' },
    );
    expect(catalog.map((entry) => entry.provider)).toEqual(['codex', 'claude']);
    expect(catalog[0]?.models[0]?.id).toBe('gpt-test');
    expect(catalog[1]?.models).toHaveLength(4);
    expect(
      await loadProviderCatalog({ allowLiveExecution: false }, { PATH: '/usr/bin:/bin' }),
    ).toEqual([]);
  });
});
