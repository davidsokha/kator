import { useEffect, useState } from 'react';
import type { ProviderKind, ProviderModelOption, ProviderReasoningOption } from '@kator/contracts';
import {
  DarkThemeIcon,
  LightThemeIcon,
  PlugsConnectedIcon,
  SlidersIcon,
  SystemThemeIcon,
  TerminalIcon,
} from '../ui/icons.js';
import {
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

export type SettingsSectionId = 'general' | 'server' | 'agents';

const THEME_OPTIONS: SegmentedProps<ThemePreference>['options'] = [
  { value: 'system', label: 'System', icon: <SystemThemeIcon size={16} /> },
  { value: 'light', label: 'Light', icon: <LightThemeIcon size={16} /> },
  { value: 'dark', label: 'Dark', icon: <DarkThemeIcon size={16} /> },
];

type SettingsGroup = 'Preferences' | 'Connections' | 'Agents';

const SETTINGS_GROUPS: readonly SettingsGroup[] = ['Preferences', 'Connections', 'Agents'];

/**
 * The server connection is not configured here: Kator connects automatically. The Server page
 * only reports the connection, and Providers holds the agent choices.
 */
const SETTINGS_SECTIONS: readonly {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly group: SettingsGroup;
  readonly terms: string;
}[] = [
  {
    id: 'general',
    label: 'General',
    group: 'Preferences',
    terms: 'appearance theme system light dark',
  },
  {
    id: 'server',
    label: 'Server',
    group: 'Connections',
    terms: 'connection status address local automatic',
  },
  {
    id: 'agents',
    label: 'Providers',
    group: 'Agents',
    terms: 'agent provider model codex claude mock',
  },
];

export interface AgentSettingsConfig {
  /** Address of the local server, shown read-only because the app connects automatically. */
  readonly serverUrl: string;
  readonly provider: ProviderKind | null;
  readonly model: string;
  readonly modelOptions?: readonly ProviderModelOption[] | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly reasoningOptions?: readonly ProviderReasoningOption[] | undefined;
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  /** A project is open and its snapshot is loaded. */
  readonly connected: boolean;
  /** The local server answered; it may still have no project open. */
  readonly serverReachable: boolean;
  /** Non-null when a turn, pending edit, export, import or recovery blocks changing the agent. */
  readonly busyReason: string | null;
  readonly onProviderChange?: ((provider: ProviderKind) => void) | undefined;
  readonly onModelChange?: ((model: string) => void) | undefined;
  readonly onReasoningChange?: ((effort: string) => void) | undefined;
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

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
    setSearch('');
  }, [open, initialSection]);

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

  const connectionLabel = agentSettings?.connected
    ? 'Connected'
    : agentSettings?.serverReachable
      ? 'No project open'
      : 'Not connected';
  const provider = agentSettings?.provider ?? null;
  const agentLocked = Boolean(agentSettings?.busyReason);
  const providerLabel =
    agentSettings?.providerOptions.find((option) => option.value === provider)?.label ??
    provider ??
    'the provider';
  const selectedModelOption = agentSettings?.modelOptions?.find(
    (option) => option.id === agentSettings.model,
  );
  const reasoningOptions = agentSettings?.reasoningOptions ?? [];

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
        <aside className="kator-settings__sidebar">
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
          <nav className="kator-settings__nav" aria-label="Settings sections">
            {SETTINGS_GROUPS.map((group) => {
              const groupSections = sections.filter((section) => section.group === group);
              if (groupSections.length === 0) return null;
              return (
                <div key={group} className="kator-settings__nav-group">
                  <p className="kator-settings__nav-label" aria-hidden="true">
                    {group}
                  </p>
                  <div className="kator-settings__nav-items">
                    {groupSections.map((section) => (
                      <button
                        key={section.id}
                        type="button"
                        className="kator-settings__nav-item"
                        aria-current={activeSection === section.id ? 'page' : undefined}
                        onClick={() => selectSection(section.id)}
                      >
                        {section.id === 'general' ? (
                          <SlidersIcon size={16} />
                        ) : section.id === 'server' ? (
                          <PlugsConnectedIcon size={16} />
                        ) : (
                          <TerminalIcon size={16} />
                        )}
                        {section.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {sections.length === 0 ? (
              <p className="kator-settings__hint" role="status">
                No settings match.
              </p>
            ) : null}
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

          {activeSection === 'server' && agentSettings ? (
            <section className="kator-settings__section" aria-labelledby="kator-settings-server">
              <div className="kator-settings__section-header">
                <h3 id="kator-settings-server" className="kator-settings__section-title">
                  Server
                </h3>
                <StatusBadge
                  tone={agentSettings.connected ? 'success' : 'neutral'}
                  label={connectionLabel}
                />
              </div>
              <div className="kator-settings__group">
                <h4 className="kator-settings__group-title">Local server</h4>
                <p className="kator-settings__hint">
                  Kator connects to its local server automatically. There is nothing to configure
                  here.
                </p>
                <div className="kator-settings__row">
                  <div className="kator-settings__row-copy">
                    <span className="kator-settings__row-label">Address</span>
                    <span className="kator-muted">
                      {agentSettings.serverUrl || 'The server is not running.'}
                    </span>
                  </div>
                </div>
                {!agentSettings.connected ? (
                  agentSettings.serverReachable ? (
                    <p className="kator-settings__hint">
                      No project is open. Open or create one to start a session.
                    </p>
                  ) : (
                    <p className="kator-settings__hint">
                      The local server is not answering. Restart Kator and reopen the project.
                    </p>
                  )
                ) : null}
              </div>
            </section>
          ) : null}

          {activeSection === 'agents' && agentSettings ? (
            <section className="kator-settings__section" aria-labelledby="kator-settings-agents">
              <div className="kator-settings__section-header">
                <h3 id="kator-settings-agents" className="kator-settings__section-title">
                  Providers
                </h3>
                <StatusBadge
                  tone={agentSettings.connected ? 'success' : 'neutral'}
                  label={connectionLabel}
                />
              </div>
              {!agentSettings.connected ? (
                <p className="kator-settings__hint">
                  Open a project to choose the provider and model its agent will use.
                </p>
              ) : agentSettings.providerOptions.length > 0 && provider ? (
                <>
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">Agent</h4>
                    <div className="kator-settings__row">
                      <div className="kator-settings__row-copy">
                        <span className="kator-settings__row-label">Provider</span>
                        <span className="kator-muted">{PROVIDER_SUMMARY_TEXT[provider]}</span>
                      </div>
                      <Select
                        ariaLabel="Agent provider"
                        size="md"
                        value={provider}
                        options={agentSettings.providerOptions}
                        disabled={agentLocked}
                        onChange={(next) => agentSettings.onProviderChange?.(next)}
                      />
                    </div>
                    <label className="kator-field">
                      <span className="kator-settings__row-label">Model</span>
                      <Input
                        ariaLabel="Model"
                        size="md"
                        value={agentSettings.model}
                        placeholder="Provider default"
                        disabled={agentLocked}
                        onValueChange={(value) => agentSettings.onModelChange?.(value)}
                      />
                      <span className="kator-settings__hint">
                        {provider === 'mock'
                          ? 'The mock provider uses a fixed model.'
                          : `${selectedModelOption ? `${selectedModelOption.label} · ` : ''}Passed to ${providerLabel} when set; blank uses its default. Changing it keeps the current session.`}
                      </span>
                    </label>
                    {reasoningOptions.length > 0 ? (
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">Reasoning</span>
                          <span className="kator-muted">
                            {`How much effort ${providerLabel} spends before replying.`}
                          </span>
                        </div>
                        <Select
                          ariaLabel="Reasoning"
                          size="md"
                          value={agentSettings?.reasoningEffort ?? ''}
                          options={reasoningOptions.map((option) => ({
                            value: option.id,
                            label: option.label,
                          }))}
                          disabled={agentLocked}
                          onChange={(next) => agentSettings?.onReasoningChange?.(next)}
                        />
                      </div>
                    ) : null}
                  </div>
                  <p className="kator-settings__hint">
                    Changes apply to your next message. Changing the provider resets consent and
                    starts a new session.
                  </p>
                  {agentSettings.busyReason ? (
                    <Notice tone="warning">{agentSettings.busyReason}</Notice>
                  ) : null}
                </>
              ) : (
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">No provider available</h4>
                  <p className="kator-settings__hint">
                    Kator did not find a signed-in Claude Code or Codex CLI that it can run on this
                    computer. Install one and sign in with its own login, then restart Kator.
                  </p>
                  <p className="kator-settings__hint">
                    Kator uses that existing sign-in; it does not install, sign in to or enable a
                    provider from this page.
                  </p>
                </div>
              )}
            </section>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
