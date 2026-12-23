import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import type {
  ProviderCatalogEntry,
  ProviderModelOption,
  ProviderReasoningOption,
} from '@kator/contracts';
import type { ProviderRuntimePolicy } from './provider-adapter.js';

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

function probeClaudeVersion(executable: string, env: NodeJS.ProcessEnv): string | undefined {
  try {
    const output = execFileSync(executable, ['--version'], {
      windowsHide: true,
      env: {
        ...windowsProbeEnv(env),
        PATH: env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: env['HOME'] ?? os.homedir(),
        LANG: env['LANG'] ?? 'C.UTF-8',
      },
      encoding: 'utf8',
      timeout: 4000,
    });
    return output.match(/\b(\d+\.\d+\.\d+)\b/)?.[1];
  } catch {
    return undefined;
  }
}

/** Builds the model/reasoning catalog for locally registered providers only. */
export async function loadProviderCatalog(
  policy: ProviderRuntimePolicy,
  env: NodeJS.ProcessEnv = process.env,
): Promise<readonly ProviderCatalogEntry[]> {
  const entries: ProviderCatalogEntry[] = [];
  if (policy.localProfiles?.codex && policy.codexExecutablePath) {
    const models = await probeCodexModelCatalog({
      executable: policy.codexExecutablePath,
      env,
      configDir: policy.localProfiles.codex.configDir,
    });
    if (models.length > 0) entries.push({ provider: 'codex', models });
  }
  if (policy.localProfiles?.claude && policy.claudeExecutablePath) {
    entries.push({
      provider: 'claude',
      models: claudeModelCatalog(probeClaudeVersion(policy.claudeExecutablePath, env)),
    });
  }
  return entries;
}
