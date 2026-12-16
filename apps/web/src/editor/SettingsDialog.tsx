import { useEffect, useState, type FormEvent } from 'react';
import type { ProviderKind } from '@kator/contracts';
import { validateLoopbackServerUrl } from '../agent-client.js';
import {
  DarkThemeIcon,
  LightThemeIcon,
  SlidersIcon,
  SystemThemeIcon,
  TerminalIcon,
} from '../ui/icons.js';
import {
  Button,
  InlineError,
  Input,
  Modal,
  Notice,
  SearchField,
  Segmented,
  Select,
  StatusBadge,
  type SegmentedProps,
  type SelectOption,
} from '../ui/primitives.js';
import type { ResolvedTheme, ThemePreference } from '../ui/theme.js';
import { PROVIDER_SUMMARY_TEXT } from './provider-guidance.js';

export type SettingsSectionId = 'general' | 'agents';

const THEME_OPTIONS: SegmentedProps<ThemePreference>['options'] = [
  { value: 'system', label: 'System', icon: <SystemThemeIcon size={16} /> },
  { value: 'light', label: 'Light', icon: <LightThemeIcon size={16} /> },
  { value: 'dark', label: 'Dark', icon: <DarkThemeIcon size={16} /> },
];

const SETTINGS_SECTIONS = [
  { id: 'general', label: 'General', terms: 'appearance theme system light dark' },
  {
    id: 'agents',
    label: 'Agents',
    terms: 'server connection url project id capability token provider model',
  },
] as const;

export interface AgentSettingsDraft {
  readonly serverUrl: string;
  readonly projectId: string;
  readonly token: string;
  readonly provider: ProviderKind | null;
  readonly model: string;
}

export interface AgentSettingsConfig {
  readonly serverUrl: string;
  readonly projectId: string;
  readonly token: string;
  readonly provider: ProviderKind | null;
  readonly model: string;
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  /** The model last used for each provider this session, used when switching provider. */
  readonly rememberedModels?: Readonly<Partial<Record<ProviderKind, string>>> | undefined;
  readonly connected: boolean;
  /** Non-null when active turns, pending edits, imports, exports, or recovery block switching. */
  readonly busyReason: string | null;
  readonly onApply: (draft: AgentSettingsDraft) => Promise<void>;
}

/**
 * The model to show when the provider changes: this dialog's unsaved draft for that provider
 * first, then the model used earlier in the session, then the provider's fixed default.
 */
export function modelForProviderSwitch(
  next: ProviderKind,
  drafts: Readonly<Partial<Record<ProviderKind, string>>>,
  remembered: Readonly<Partial<Record<ProviderKind, string>>> | undefined,
): string {
  return drafts[next] ?? remembered?.[next] ?? (next === 'mock' ? 'mock-v1' : '');
}

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly initialSection?: SettingsSectionId | undefined;
  readonly onClose: () => void;
  readonly themePreference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
  readonly onThemePreferenceChange: (preference: ThemePreference) => void;
  readonly agentSettings?: AgentSettingsConfig | undefined;
}

/** Workspace preferences dialog; changes apply immediately without creating project revisions. */
export function SettingsDialog({
  open,
  initialSection = 'general',
  onClose,
  themePreference,
  resolvedTheme,
  onThemePreferenceChange,
  agentSettings,
}: SettingsDialogProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');

  const [draftServerUrl, setDraftServerUrl] = useState(agentSettings?.serverUrl ?? '');
  const [draftProjectId, setDraftProjectId] = useState(agentSettings?.projectId ?? '');
  const [draftToken, setDraftToken] = useState(agentSettings?.token ?? '');
  const [draftProvider, setDraftProvider] = useState<ProviderKind | null>(
    agentSettings?.provider ?? null,
  );
  const [draftModel, setDraftModel] = useState(agentSettings?.model ?? '');
  // Unsaved model text per provider, so toggling the provider does not discard what was typed.
  const [modelDrafts, setModelDrafts] = useState<Partial<Record<ProviderKind, string>>>({});
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentApplying, setAgentApplying] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
    setSearch('');
  }, [open, initialSection]);

  // Forget unsaved per-provider model text between visits, not on every parent render.
  useEffect(() => {
    if (!open) return;
    setModelDrafts({});
  }, [open]);

  useEffect(() => {
    if (!open || !agentSettings) return;
    setDraftServerUrl(agentSettings.serverUrl);
    setDraftProjectId(agentSettings.projectId);
    setDraftToken(agentSettings.token);
    setDraftProvider(agentSettings.provider);
    setDraftModel(agentSettings.model);
    setAgentError(null);
    setAgentApplying(false);
  }, [open, agentSettings]);

  const words = search.trim().toLowerCase().split(/\s+/);
  const sections = SETTINGS_SECTIONS.filter(
    ({ id, terms }) =>
      (id === 'general' || Boolean(agentSettings)) &&
      words.every((word) => `${id} ${terms}`.includes(word)),
  );

  function selectSection(section: SettingsSectionId) {
    setActiveSection(section);
    setSearch('');
  }

  function changeProvider(next: ProviderKind) {
    if (draftProvider) {
      setModelDrafts((prev) => ({ ...prev, [draftProvider]: draftModel }));
    }
    setDraftProvider(next);
    setDraftModel(modelForProviderSwitch(next, modelDrafts, agentSettings?.rememberedModels));
  }

  const isAgentDirty = Boolean(
    agentSettings &&
    (draftServerUrl !== agentSettings.serverUrl ||
      draftProjectId !== agentSettings.projectId ||
      draftToken !== agentSettings.token ||
      draftProvider !== agentSettings.provider ||
      draftModel !== agentSettings.model),
  );

  async function handleAgentSubmit(event: FormEvent) {
    event.preventDefault();
    if (!agentSettings) return;
    if (agentSettings.busyReason) {
      setAgentError(agentSettings.busyReason);
      return;
    }
    const urlCheck = validateLoopbackServerUrl(draftServerUrl);
    if (!urlCheck.ok) {
      setAgentError(urlCheck.error);
      return;
    }
    if (!draftProjectId.trim()) {
      setAgentError('Enter a project ID.');
      return;
    }
    if (!draftToken.trim()) {
      setAgentError('Enter the local capability token.');
      return;
    }
    setAgentError(null);
    setAgentApplying(true);
    try {
      await agentSettings.onApply({
        serverUrl: urlCheck.url,
        projectId: draftProjectId.trim(),
        token: draftToken,
        provider: draftProvider,
        model: draftModel.trim(),
      });
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : String(err));
    } finally {
      setAgentApplying(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      hideTitle
      size="lg"
      className="kator-settings-dialog"
    >
      <div className="kator-settings">
        <aside className="kator-settings__sidebar" aria-label="Settings sections">
          <form
            className="kator-settings__search"
            role="search"
            aria-label="Settings"
            onSubmit={(event) => {
              event.preventDefault();
              if (sections.length === 1) selectSection(sections[0]!.id);
            }}
          >
            <SearchField
              size="lg"
              ariaLabel="Search settings"
              placeholder="Search"
              value={search}
              onValueChange={setSearch}
            />
          </form>
          <nav className="kator-settings__nav" aria-label="Preferences">
            <p className="kator-settings__nav-label" aria-hidden="true">
              Preferences
            </p>
            <div className="kator-settings__nav-items">
              {sections.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className="kator-settings__nav-item"
                  aria-current={activeSection === section.id ? 'page' : undefined}
                  onClick={() => selectSection(section.id)}
                >
                  {section.id === 'general' ? (
                    <SlidersIcon size={16} />
                  ) : (
                    <TerminalIcon size={16} />
                  )}
                  {section.label}
                </button>
              ))}
              {sections.length === 0 ? (
                <p className="kator-settings__hint" role="status">
                  No settings match.
                </p>
              ) : null}
            </div>
          </nav>
          <nav className="kator-settings__nav kator-settings__links" aria-label="Resources">
            <p className="kator-settings__nav-label" aria-hidden="true">
              Resources
            </p>
            <a
              className="kator-settings__link"
              href="https://github.com/davidsokha/kator"
              target="_blank"
              rel="noreferrer"
            >
              GitHub
            </a>
          </nav>
        </aside>

        <div className="kator-settings__content">
          {activeSection === 'general' ? (
            <section className="kator-settings__section" aria-labelledby="kator-settings-general">
              <h3 id="kator-settings-general" className="kator-settings__section-title">
                General
              </h3>
              <div className="kator-settings__group">
                <h4 className="kator-settings__group-title">Appearance</h4>
                <div className="kator-settings__row">
                  <div className="kator-settings__row-copy">
                    <span className="kator-settings__row-label">Theme</span>
                    <span className="kator-muted">
                      {themePreference === 'system'
                        ? `Following your system’s ${resolvedTheme} theme.`
                        : 'Applies across the editor.'}
                    </span>
                  </div>
                  <Segmented
                    ariaLabel="Theme"
                    size="lg"
                    fit="content"
                    value={themePreference}
                    options={THEME_OPTIONS}
                    onChange={onThemePreferenceChange}
                  />
                </div>
              </div>
            </section>
          ) : null}

          {activeSection === 'agents' && agentSettings ? (
            <section className="kator-settings__section" aria-labelledby="kator-settings-agents">
              <div className="kator-settings__section-header">
                <h3 id="kator-settings-agents" className="kator-settings__section-title">
                  Agents
                </h3>
                <StatusBadge
                  tone={agentSettings.connected ? 'success' : 'neutral'}
                  label={agentSettings.connected ? 'Connected' : 'Disconnected'}
                />
              </div>
              <form className="kator-settings__form" onSubmit={(e) => void handleAgentSubmit(e)}>
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">Server connection</h4>
                  <p className="kator-settings__hint">
                    Tokens are kept in memory for this session only and are never written to browser
                    storage.
                  </p>
                  <div className="kator-settings__fields">
                    <label className="kator-field">
                      <span className="kator-settings__row-label">Server URL</span>
                      <Input
                        ariaLabel="Server URL"
                        size="md"
                        value={draftServerUrl}
                        placeholder="http://127.0.0.1:4173"
                        disabled={agentApplying}
                        onValueChange={setDraftServerUrl}
                      />
                    </label>
                    <label className="kator-field">
                      <span className="kator-settings__row-label">Project ID</span>
                      <Input
                        ariaLabel="Project ID"
                        size="md"
                        value={draftProjectId}
                        placeholder="proj-..."
                        disabled={agentApplying}
                        onValueChange={setDraftProjectId}
                      />
                    </label>
                  </div>
                  <label className="kator-field">
                    <span className="kator-settings__row-label">Capability token</span>
                    <Input
                      ariaLabel="Capability token"
                      size="md"
                      type="password"
                      value={draftToken}
                      disabled={agentApplying}
                      onValueChange={setDraftToken}
                    />
                  </label>
                </div>

                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">Provider and model</h4>
                  {agentSettings.providerOptions.length > 0 && draftProvider ? (
                    <div className="kator-settings__row">
                      <div className="kator-settings__row-copy">
                        <span className="kator-settings__row-label">Provider</span>
                        <span className="kator-muted">
                          Configured by the connected local server. Changing provider resets consent
                          and starts a new session on your next message.
                        </span>
                        <span className="kator-muted">{PROVIDER_SUMMARY_TEXT[draftProvider]}</span>
                      </div>
                      <Select
                        ariaLabel="Default agent provider"
                        size="md"
                        value={draftProvider}
                        options={agentSettings.providerOptions}
                        disabled={agentApplying}
                        onChange={changeProvider}
                      />
                    </div>
                  ) : (
                    <p className="kator-settings__hint">
                      No agent providers are configured by the connected server yet.
                    </p>
                  )}
                  <label className="kator-field">
                    <span className="kator-settings__row-label">Model</span>
                    <Input
                      ariaLabel="Model"
                      size="md"
                      value={draftModel}
                      placeholder="Model name"
                      disabled={agentApplying}
                      onValueChange={setDraftModel}
                    />
                    <span className="kator-settings__hint">
                      {draftProvider && draftProvider !== 'mock'
                        ? `Passed to ${
                            agentSettings.providerOptions.find(
                              (option) => option.value === draftProvider,
                            )?.label ?? draftProvider
                          }. Changing it keeps the current session.`
                        : 'The mock provider uses a fixed model.'}
                    </span>
                  </label>
                </div>

                {agentSettings.busyReason ? (
                  <Notice tone="warning">{agentSettings.busyReason}</Notice>
                ) : null}
                {agentError && agentError !== agentSettings.busyReason ? (
                  <InlineError>{agentError}</InlineError>
                ) : null}

                <div className="kator-settings__actions">
                  <Button
                    type="button"
                    size="md"
                    variant="ghost"
                    disabled={agentApplying || !isAgentDirty}
                    onClick={() => {
                      setDraftServerUrl(agentSettings.serverUrl);
                      setDraftProjectId(agentSettings.projectId);
                      setDraftToken(agentSettings.token);
                      setDraftProvider(agentSettings.provider);
                      setDraftModel(agentSettings.model);
                      setAgentError(null);
                    }}
                  >
                    Discard changes
                  </Button>
                  <Button
                    type="submit"
                    size="md"
                    variant="primary"
                    disabled={agentApplying || Boolean(agentSettings.busyReason)}
                  >
                    {agentApplying ? 'Connecting…' : 'Connect & Apply'}
                  </Button>
                </div>
              </form>
            </section>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
