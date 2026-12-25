import type { ProviderKind } from '@kator/contracts';
import type { SelectOption } from '../ui/primitives.js';

/** Every provider Kator knows, installed or not, by the name people see. */
export const PROVIDER_OPTIONS: readonly SelectOption<ProviderKind>[] = [
  { value: 'mock', label: 'Mock (CI)' },
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'antigravity', label: 'Antigravity' },
];

export const providerName = (kind: ProviderKind): string =>
  PROVIDER_OPTIONS.find((option) => option.value === kind)?.label ?? kind;
