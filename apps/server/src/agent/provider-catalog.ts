import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ProviderCatalogEntry,
  ProviderModelOption,
  ProviderReasoningOption,
} from '@kator/contracts';
import type { ProviderRuntimePolicy } from './provider-adapter.js';
import { buildCleanAcpEnv } from './acp-provider.js';

const REASONING_LABELS: Readonly<Record<string, string>> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};

/** Variables a native Windows CLI needs to find the system and its own profile. */
function windowsProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return {};
  return Object.fromEntries(
    ['SystemRoot', 'windir', 'USERPROFILE', 'TEMP', 'TMP'].flatMap((name) =>
      env[name] ? [[name, env[name]]] : [],
    ),
  );
}

function reasoningOption(id: string, description?: string): ProviderReasoningOption {
  return {
    id,
    label: REASONING_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1),
    ...(description ? { description } : {}),
  };
}

/**
 * Claude Code model choices and effort levels adapted from T3 Code's
 * `apps/server/src/provider/model-manifest.json` at commit
 * 36df167dc70d1d1d4291f111db0a580e71fbb278.
 *
 * MIT License — Copyright (c) 2026 T3 Tools Inc.
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions: The above copyright
 * notice and this permission notice shall be included in all copies or substantial portions of
 * the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
 * PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
 * LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 *
 * Only current models compatible with the installed CLI version are listed; arbitrary model
 * names remain accepted through the custom field.
 */
interface ClaudeCatalogModel {
  readonly id: string;
  readonly label: string;
  readonly minVersion: string;
  readonly efforts: readonly string[];
  readonly defaultReasoningEffort: string;
}

const CLAUDE_MODELS: readonly ClaudeCatalogModel[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    minVersion: '2.1.280',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    minVersion: '2.1.284',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'high',
  },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    minVersion: '2.1.321',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    minVersion: '2.1.293',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'medium',
  },
];

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number(part));
  const right = b.split('.').map((part) => Number(part));
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Current Claude models supported by the installed CLI version; unknown versions keep all. */
export function claudeModelCatalog(version?: string | null): readonly ProviderModelOption[] {
  const parsed = version?.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
  return CLAUDE_MODELS.filter(
    (model) => !parsed || compareVersions(parsed, model.minVersion) >= 0,
  ).map((model, index) => ({
    id: model.id,
    label: model.label,
    ...(index === 0 ? { isDefault: true } : {}),
    defaultReasoningEffort: model.defaultReasoningEffort,
    reasoningEfforts: model.efforts.map((id) => reasoningOption(id)),
  }));
}

/** Parses the `model/list` response from the Codex App Server into display-ready options. */
export function parseCodexModelList(result: unknown): readonly ProviderModelOption[] {
  const data =
    result && typeof result === 'object' && Array.isArray((result as { data?: unknown }).data)
      ? ((result as { data: unknown[] }).data ?? [])
      : [];
  const models: ProviderModelOption[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (record['hidden'] === true) continue;
    const id =
      typeof record['id'] === 'string'
        ? record['id']
        : typeof record['model'] === 'string'
          ? record['model']
          : '';
    if (!id) continue;
    const rawEfforts = Array.isArray(record['supportedReasoningEfforts'])
      ? (record['supportedReasoningEfforts'] as unknown[])
      : [];
    const reasoningEfforts: ProviderReasoningOption[] = [];
    for (const effort of rawEfforts) {
      if (typeof effort === 'string') {
        reasoningEfforts.push(reasoningOption(effort));
      } else if (effort && typeof effort === 'object') {
        const item = effort as Record<string, unknown>;
        const effortId = typeof item['reasoningEffort'] === 'string' ? item['reasoningEffort'] : '';
        if (!effortId) continue;
        reasoningEfforts.push(
          reasoningOption(
            effortId,
            typeof item['description'] === 'string' ? item['description'] : undefined,
          ),
        );
      }
    }
    const defaultEffort =
      typeof record['defaultReasoningEffort'] === 'string' &&
      reasoningEfforts.some((option) => option.id === record['defaultReasoningEffort'])
        ? record['defaultReasoningEffort']
        : undefined;
    models.push({
      id,
      label:
        typeof record['displayName'] === 'string' && record['displayName'].trim()
          ? record['displayName'].trim()
          : id,
      ...(typeof record['description'] === 'string' && record['description'].trim()
        ? { description: record['description'].trim() }
        : {}),
      ...(record['isDefault'] === true ? { isDefault: true } : {}),
      ...(Array.isArray(record['inputModalities']) && record['inputModalities'].includes('audio')
        ? { hearsAudio: true }
        : {}),
      ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
      reasoningEfforts,
    });
  }
  return models;
}

/**
 * Asks the installed Codex App Server for its own model list. This is a local protocol probe
 * with a short timeout; it never sends a prompt or forwards API keys, and failure leaves the
 * provider usable through the custom model field.
 */
export function probeCodexModelCatalog(input: {
  readonly executable: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly configDir?: string | undefined;
  readonly timeoutMs?: number;
}): Promise<readonly ProviderModelOption[]> {
  const hostEnv = input.env ?? process.env;
  const env: NodeJS.ProcessEnv = {
    ...windowsProbeEnv(hostEnv),
    PATH: hostEnv['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: hostEnv['HOME'] ?? os.homedir(),
    LANG: hostEnv['LANG'] ?? 'C.UTF-8',
    ...(input.configDir
      ? { CODEX_HOME: input.configDir }
      : hostEnv['CODEX_HOME']
        ? { CODEX_HOME: hostEnv['CODEX_HOME'] }
        : {}),
  };
  return new Promise<readonly ProviderModelOption[]>((resolve) => {
    let settled = false;
    let buffer = '';
    const finish = (models: readonly ProviderModelOption[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGTERM');
      resolve(models);
    };
    const child = spawn(
      input.executable,
      [
        'app-server',
        '--stdio',
        '--disable',
        'shell_tool',
        '--disable',
        'unified_exec',
        '--disable',
        'apps',
      ],
      { env, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    const timer = setTimeout(() => finish([]), input.timeoutMs ?? 6000);
    const send = (message: unknown) => {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch {
        finish([]);
      }
    };
    child.on('error', () => finish([]));
    child.on('exit', () => finish([]));
    child.stdin.on('error', () => finish([]));
    child.stdout.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const event = JSON.parse(line) as Record<string, unknown>;
            if (event['id'] === 1 && event['method'] === undefined) {
              send({ jsonrpc: '2.0', method: 'initialized' });
              send({ jsonrpc: '2.0', id: 2, method: 'model/list', params: {} });
            } else if (event['id'] === 2 && event['method'] === undefined) {
              finish(parseCodexModelList(event['result']));
              return;
            }
          } catch {
            // Ignore malformed probe lines; the timeout bounds the probe.
          }
        }
        newline = buffer.indexOf('\n');
      }
    });
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        clientInfo: { name: 'kator', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
    });
    // Windows throws from spawn, rather than emitting an error, for a file it cannot run.
  }).catch(() => []);
}

function probeClaudeVersion(
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      executable,
      ['--version'],
      {
        windowsHide: true,
        env: {
          ...windowsProbeEnv(env),
          PATH: env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
          HOME: env['HOME'] ?? os.homedir(),
          LANG: env['LANG'] ?? 'C.UTF-8',
        },
        encoding: 'utf8',
        timeout: 4000,
      },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') {
          resolve(undefined);
          return;
        }
        resolve(stdout.match(/\b(\d+\.\d+\.\d+)\b/)?.[1]);
      },
    );
  });
}

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
const LABEL_EFFORT_SUFFIX_RE = /\s*\((Low|Medium|High|XHigh|Extra High|Max)\)\s*$/i;

/** Parses dynamic models from an ACP `session/new` response (OpenCode configOptions or Antigravity availableModels). */
export function parseAcpSessionModels(result: unknown): readonly ProviderModelOption[] {
  if (!result || typeof result !== 'object') return [];
  const record = result as Record<string, unknown>;
  const models: ProviderModelOption[] = [];

  // Antigravity format: { models: { availableModels: [{ modelId, name }] } }
  // Group effort-suffixed variants (e.g. gemini-4-neon-high / "Gemini Neon (High)") into one
  // model with selectable reasoningEfforts so the Reasoning pane works cleanly.
  const agyModels = record['models'];
  if (
    agyModels &&
    typeof agyModels === 'object' &&
    Array.isArray((agyModels as Record<string, unknown>)['availableModels'])
  ) {
    const list = (agyModels as { availableModels: unknown[] }).availableModels;
    const grouped = new Map<
      string,
      {
        id: string;
        label: string;
        efforts: Set<string>;
        defaultEffort?: string;
      }
    >();
    const order: string[] = [];

    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const rawId = typeof entry['modelId'] === 'string' ? entry['modelId'] : '';
      if (!rawId) continue;
      const rawLabel = typeof entry['name'] === 'string' && entry['name'] ? entry['name'] : rawId;
      const effortMatch = rawId.match(EFFORT_SUFFIX_RE);
      if (effortMatch) {
        const effort = effortMatch[1]!.toLowerCase();
        const baseId = rawId.slice(0, rawId.length - effortMatch[0].length);
        const baseLabel = rawLabel.replace(LABEL_EFFORT_SUFFIX_RE, '').trim() || baseId;
        let bucket = grouped.get(baseId);
        if (!bucket) {
          bucket = { id: baseId, label: baseLabel, efforts: new Set(), defaultEffort: effort };
          grouped.set(baseId, bucket);
          order.push(baseId);
        }
        bucket.efforts.add(effort);
      } else if (!grouped.has(rawId)) {
        grouped.set(rawId, { id: rawId, label: rawLabel, efforts: new Set() });
        order.push(rawId);
      }
    }

    for (const [index, key] of order.entries()) {
      const bucket = grouped.get(key)!;
      const sortedEfforts = [...bucket.efforts].sort((a, b) => {
        const ai = EFFORT_ORDER.indexOf(a as (typeof EFFORT_ORDER)[number]);
        const bi = EFFORT_ORDER.indexOf(b as (typeof EFFORT_ORDER)[number]);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
      models.push({
        id: bucket.id,
        label: bucket.label,
        ...(index === 0 ? { isDefault: true } : {}),
        ...(bucket.defaultEffort ? { defaultReasoningEffort: bucket.defaultEffort } : {}),
        reasoningEfforts: sortedEfforts.map((id) => reasoningOption(id)),
      });
    }
    if (models.length > 0) return models;
  }

  // OpenCode format: { configOptions: [{ id: 'model', currentValue, options: [{ value, name }] }, { id: 'effort', category: 'thought_level', ... }] }
  if (Array.isArray(record['configOptions'])) {
    let variantEfforts: ProviderReasoningOption[] = [];
    let defaultVariant: string | undefined;
    for (const opt of record['configOptions']) {
      if (!opt || typeof opt !== 'object') continue;
      const config = opt as Record<string, unknown>;
      const isEffortConfig =
        config['id'] === 'effort' ||
        config['id'] === 'variant' ||
        config['category'] === 'thought_level' ||
        config['category'] === 'reasoning';
      if (!isEffortConfig) continue;
      const current = typeof config['currentValue'] === 'string' ? config['currentValue'] : '';
      if (current && current !== 'default' && current !== 't3:default') {
        defaultVariant = current;
      }
      const rawOptions = Array.isArray(config['options']) ? (config['options'] as unknown[]) : [];
      const seen = new Set<string>();
      const parsed: ProviderReasoningOption[] = [];
      for (const raw of rawOptions) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const id = typeof item['value'] === 'string' ? item['value'].toLowerCase() : '';
        if (!id || id === 'default' || id === 't3:default' || seen.has(id)) continue;
        seen.add(id);
        parsed.push(reasoningOption(id));
      }
      // OpenCode reports effort options for the initial default model only (e.g. low/high/max),
      // while other models in the same catalog support medium/xhigh. Ensure standard levels are
      // selectable whenever OpenCode advertises the effort/thought_level config option.
      for (const standard of EFFORT_ORDER) {
        if (!seen.has(standard)) {
          seen.add(standard);
          parsed.push(reasoningOption(standard));
        }
      }
      parsed.sort((a, b) => {
        const ai = EFFORT_ORDER.indexOf(a.id as (typeof EFFORT_ORDER)[number]);
        const bi = EFFORT_ORDER.indexOf(b.id as (typeof EFFORT_ORDER)[number]);
        if (ai === -1 && bi === -1) return a.id.localeCompare(b.id);
        if (ai === -1) return -1;
        if (bi === -1) return 1;
        return ai - bi;
      });
      variantEfforts = parsed;
    }

    for (const opt of record['configOptions']) {
      if (!opt || typeof opt !== 'object') continue;
      const config = opt as Record<string, unknown>;
      if (config['id'] !== 'model' && config['category'] !== 'model') continue;
      const currentValue = typeof config['currentValue'] === 'string' ? config['currentValue'] : '';
      const rawOptions = Array.isArray(config['options']) ? (config['options'] as unknown[]) : [];
      for (const raw of rawOptions) {
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const id = typeof item['value'] === 'string' ? item['value'] : '';
        if (!id) continue;
        const rawName = typeof item['name'] === 'string' && item['name'] ? item['name'] : id;
        const slashIdx = rawName.indexOf(' / ');
        const upstream = slashIdx > 0 ? rawName.slice(0, slashIdx).trim() : undefined;
        const label = slashIdx > 0 ? rawName.slice(slashIdx + 3).trim() || rawName : rawName;
        models.push({
          id,
          label,
          ...(upstream ? { description: upstream } : {}),
          ...(id === currentValue ? { isDefault: true } : {}),
          ...(defaultVariant ? { defaultReasoningEffort: defaultVariant } : {}),
          reasoningEfforts: variantEfforts,
        });
      }
    }
  }
  return models;
}

async function probeAcpModelCatalog(input: {
  readonly provider: 'opencode' | 'antigravity';
  readonly executable: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<readonly ProviderModelOption[]> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `kator-acp-probe-${input.provider}-`));
  const args =
    input.provider === 'antigravity'
      ? ['acp', '--disable-telemetry', '--include-default-customizations=false']
      : ['acp'];
  const env: NodeJS.ProcessEnv = buildCleanAcpEnv(input.env, tmpDir);
  if (input.provider === 'opencode') {
    const cfg = path.join(tmpDir, 'opencode.json');
    fs.writeFileSync(
      cfg,
      JSON.stringify({ permission: { '*': 'deny' }, autoupdate: false, share: 'disabled' }),
      'utf8',
    );
    env['OPENCODE_CONFIG'] = cfg;
  }

  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.executable, args, {
        cwd: tmpDir,
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Ignore post-failure temp lock.
      }
      resolve([]);
      return;
    }
    const finish = (models: readonly ProviderModelOption[]): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin?.end();
      } catch {
        // Ignore already-closed stdin.
      }
      child.kill();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Ignore post-exit temp lock.
      }
      resolve(models);
    };
    const timer = setTimeout(() => finish([]), 15_000);
    const send = (payload: Record<string, unknown>): void => {
      if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };
    child.stdin?.on('error', () => finish([]));
    child.on('error', () => finish([]));
    child.on('exit', () => finish([]));
    child.stdout?.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const event = JSON.parse(line) as Record<string, unknown>;
            if (event['id'] === 1 && event['method'] === undefined) {
              send({
                jsonrpc: '2.0',
                id: 2,
                method: 'session/new',
                params: { cwd: tmpDir, mcpServers: [] },
              });
            } else if (event['id'] === 2 && event['method'] === undefined) {
              finish(parseAcpSessionModels(event['result']));
              return;
            }
          } catch {
            // Ignore malformed probe lines.
          }
        }
        newline = buffer.indexOf('\n');
      }
    });
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'kator', version: '0.1.0' },
      },
    });
  });
}

/** Builds the model/reasoning catalog for locally registered providers only. */
export async function loadProviderCatalog(
  policy: ProviderRuntimePolicy,
  env: NodeJS.ProcessEnv = process.env,
): Promise<readonly ProviderCatalogEntry[]> {
  const [codexModels, claudeVersion, opencodeModels, antigravityModels] = await Promise.all([
    policy.localProfiles?.codex && policy.codexExecutablePath
      ? probeCodexModelCatalog({
          executable: policy.codexExecutablePath,
          env,
          configDir: policy.localProfiles.codex.configDir,
        })
      : Promise.resolve([]),
    policy.localProfiles?.claude && policy.claudeExecutablePath
      ? probeClaudeVersion(policy.claudeExecutablePath, env)
      : Promise.resolve(undefined),
    policy.opencodeExecutablePath
      ? probeAcpModelCatalog({
          provider: 'opencode',
          executable: policy.opencodeExecutablePath,
          env,
        })
      : Promise.resolve([]),
    policy.antigravityExecutablePath
      ? probeAcpModelCatalog({
          provider: 'antigravity',
          executable: policy.antigravityExecutablePath,
          env,
        })
      : Promise.resolve([]),
  ]);
  const entries: ProviderCatalogEntry[] = [];
  if (codexModels.length > 0) entries.push({ provider: 'codex', models: codexModels });
  if (policy.localProfiles?.claude && policy.claudeExecutablePath) {
    entries.push({ provider: 'claude', models: claudeModelCatalog(claudeVersion) });
  }
  if (opencodeModels.length > 0) entries.push({ provider: 'opencode', models: opencodeModels });
  if (antigravityModels.length > 0) {
    entries.push({ provider: 'antigravity', models: antigravityModels });
  }
  return entries;
}
