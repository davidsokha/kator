import type { EditMode } from './auto-edit.js';
import type { ProviderKind } from '@kator/contracts';

const STORAGE_KEY = 'kator.agent.preferences';
const DISABLED_KEY = 'kator.agent.disabledProviders';
export const TRANSLATION_KEY = 'kator.translation.preferences';
const PROVIDER_KINDS: readonly ProviderKind[] = [
  'mock',
  'codex',
  'claude',
  'opencode',
  'antigravity',
];
const REASONING_ID_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;

export interface AgentPreferences {
  readonly provider: ProviderKind | null;
  readonly models: Partial<Record<ProviderKind, string>>;
  readonly reasoning: Partial<Record<ProviderKind, string>>;
}

export function defaultAgentPreferences(): AgentPreferences {
  return { provider: null, models: { mock: 'mock-v1' }, reasoning: {} };
}

function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === 'string' && (PROVIDER_KINDS as readonly string[]).includes(value);
}

function readStringMap(
  value: unknown,
  sanitize: (text: string) => string | null,
): Partial<Record<ProviderKind, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Partial<Record<ProviderKind, string>> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isProviderKind(key) || typeof raw !== 'string') continue;
    const cleaned = sanitize(raw.trim());
    if (cleaned) result[key] = cleaned;
  }
  return result;
}

/** The provider, model and reasoning chosen per provider, kept locally like other view prefs. */
export function readAgentPreferences(
  storage: Storage | null = safeStorage(),
  key: typeof STORAGE_KEY | typeof TRANSLATION_KEY = STORAGE_KEY,
): AgentPreferences {
  if (!storage) return defaultAgentPreferences();
  try {
    const raw: unknown = JSON.parse(storage.getItem(key) ?? 'null');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultAgentPreferences();
    const record = raw as Record<string, unknown>;
    const models = readStringMap(record['models'], (text) =>
      text.length > 0 && text.length <= 200 ? text : null,
    );
    const reasoning = readStringMap(record['reasoning'], (text) =>
      REASONING_ID_RE.test(text) ? text : null,
    );
    return {
      provider: isProviderKind(record['provider']) ? record['provider'] : null,
      models: { mock: 'mock-v1', ...models },
      reasoning,
    };
  } catch {
    return defaultAgentPreferences();
  }
}

export function saveAgentPreferences(
  preferences: AgentPreferences,
  storage: Storage | null = safeStorage(),
  key: typeof STORAGE_KEY | typeof TRANSLATION_KEY = STORAGE_KEY,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(preferences));
  } catch {
    // Storage can be unavailable (private window); the choice still applies for now.
  }
}

/** Providers the person turned off; Kator offers them for neither chat nor translation. */
export function readDisabledProviders(
  storage: Storage | null = safeStorage(),
): readonly ProviderKind[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(DISABLED_KEY) ?? 'null');
    return Array.isArray(raw) ? raw.filter(isProviderKind) : [];
  } catch {
    return [];
  }
}

export function saveDisabledProviders(
  providers: readonly ProviderKind[],
  storage: Storage | null = safeStorage(),
): void {
  try {
    storage?.setItem(DISABLED_KEY, JSON.stringify(providers));
  } catch {
    // The choice still applies until Kator closes.
  }
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export const EDIT_MODE_KEY = 'kator.agent.editMode';
export function readEditMode(storage: Storage | null = safeStorage()): EditMode {
  try {
    const mode = storage?.getItem(EDIT_MODE_KEY);
    return mode === 'auto' || mode === 'full' ? mode : 'propose';
  } catch {
    return 'propose';
  }
}
export function saveEditMode(mode: EditMode, storage: Storage | null = safeStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(EDIT_MODE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}
