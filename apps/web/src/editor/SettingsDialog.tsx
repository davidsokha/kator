import { useEffect, useState } from 'react';
import type {
  LocalModelPackage,
  LocalModelsResponse,
  ProviderKind,
  ProviderModelOption,
  ProviderReasoningOption,
} from '@kator/contracts';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n, type LocalePreference, type MessageKey } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  CpuIcon,
  DarkThemeIcon,
  LightThemeIcon,
  PlugsConnectedIcon,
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
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { PROVIDER_SUMMARY_KEYS } from './provider-guidance.js';

export type SettingsSectionId = 'general' | 'server' | 'agents' | 'local-ai';

/** Server-backed model management actions surfaced in Settings → Local AI. */
export interface LocalAiApi {
  readonly list: () => Promise<LocalModelsResponse>;
  readonly downloadWhisper?: () => Promise<LocalModelsResponse>;
  readonly importPackage: (modelId: string, sourceDir: string) => Promise<LocalModelsResponse>;
  readonly verify: (modelId: string) => Promise<LocalModelsResponse>;
  readonly remove: (modelId: string) => Promise<LocalModelsResponse>;
  readonly listFolder: ListFolder;
}

type SettingsGroup = 'Preferences' | 'Connections' | 'Agents';

const SETTINGS_GROUP_KEYS: Record<SettingsGroup, MessageKey> = {
  Preferences: 'settings.preferencesGroup',
  Connections: 'settings.group.connections',
  Agents: 'settings.group.agents',
};

const SETTINGS_GROUPS: readonly SettingsGroup[] = ['Preferences', 'Connections', 'Agents'];

/**
 * The server connection is not configured here: Kator connects automatically. The Server page
 * only reports the connection, and Providers holds the agent choices.
 */
const SETTINGS_SECTIONS: readonly {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly labelKey: MessageKey;
  readonly group: SettingsGroup;
  readonly terms: string;
}[] = [
  {
    id: 'general',
    label: 'General',
    labelKey: 'settings.section.general',
    group: 'Preferences',
    terms:
      'general appearance theme system light dark language locale khmer english ទូទៅ រូបរាង ផ្ទៃពណ៌ ប្រព័ន្ធ ភ្លឺ ងងឹត ភាសា ខ្មែរ',
  },
  {
    id: 'local-ai',
    label: 'Local AI',
    labelKey: 'settings.section.localAi',
    group: 'Preferences',
    terms:
      'local ai offline model install verify remove import folder ocr speech voice storage AI ក្នុងម៉ាស៊ីន ម៉ូដែល',
  },
  {
    id: 'server',
    label: 'Server',
    labelKey: 'settings.section.server',
    group: 'Connections',
    terms: 'connection status address local automatic',
  },
  {
    id: 'agents',
    label: 'Providers',
    labelKey: 'settings.section.providers',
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
  readonly localePreference?: LocalePreference | undefined;
  readonly onLocalePreferenceChange?: ((preference: LocalePreference) => void) | undefined;
  readonly agentSettings?: AgentSettingsConfig | undefined;
  readonly localAiApi?: LocalAiApi | undefined;
}

function modelSizeLabel(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${mib.toFixed(2)} MiB`;
}

function modelErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    return error.message.replace(/^[A-Z_]+:\s*/, '');
  }
  return fallback;
}

/** Workspace preferences dialog; changes apply immediately without creating project revisions. */
export function SettingsDialog({
  open,
  initialSection = 'general',
  onClose,
  themePreference,
  resolvedTheme,
  onThemePreferenceChange,
  localePreference: localePreferenceProp,
  onLocalePreferenceChange: onLocalePreferenceChangeProp,
  agentSettings,
  localAiApi,
}: SettingsDialogProps) {
  const {
    t,
    locale,
    preference: contextLocalePreference,
    setPreference,
    formatBytes: formatDiskBytes,
  } = useI18n();
  const localePreference = localePreferenceProp ?? contextLocalePreference;
  const onLocalePreferenceChange = onLocalePreferenceChangeProp ?? setPreference;

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');

  const [localModels, setLocalModels] = useState<LocalModelsResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);
  const [modelBusy, setModelBusy] = useState<string | null>(null);
  const [importPicking, setImportPicking] = useState<string | null>(null);
  const [importTarget, setImportTarget] = useState<LocalModelPackage | null>(null);
  const [importFolder, setImportFolder] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<LocalModelPackage | null>(null);
  const desktopAvailable = isDesktopShell();

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
    setSearch('');
    setModelsError(null);
    setModelsNotice(null);
    setImportPicking(null);
    setImportTarget(null);
    setRemoveTarget(null);
  }, [open, initialSection]);

  async function loadLocalModels() {
    if (!localAiApi) return;
    setModelsLoading(true);
    setModelsError(null);
    try {
      setLocalModels(await localAiApi.list());
    } catch (err) {
      setModelsError(modelErrorMessage(err, t('settings.localAi.genericError')));
    } finally {
      setModelsLoading(false);
    }
  }

  useEffect(() => {
    if (!open || activeSection !== 'local-ai' || !localAiApi) return;
    void loadLocalModels();
    // The API object is stable for one connection; reloading is explicit or on section entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeSection, localAiApi]);

  async function runModelAction(
    modelId: string,
    action: () => Promise<LocalModelsResponse>,
    successMessage: string,
  ) {
    if (!localAiApi) return;
    setModelBusy(modelId);
    setModelsError(null);
    setModelsNotice(null);
    try {
      setLocalModels(await action());
      setModelsNotice(successMessage);
    } catch (err) {
      setModelsError(modelErrorMessage(err, t('settings.localAi.genericError')));
    } finally {
      setModelBusy(null);
    }
  }

  async function chooseImportFolder(target: LocalModelPackage): Promise<void> {
    if (!desktopAvailable) {
      setImportFolder(null);
      setImportTarget(target);
      return;
    }
    setImportPicking(target.id);
    setModelsError(null);
    try {
      const folder = await invokeDesktop<string | null>('pick_project_folder', {
        title: t('native.pickModelFolderTitle'),
      });
      if (!folder) return;
      setImportTarget(target);
      setImportFolder(folder);
    } catch (err) {
      setModelsError(modelErrorMessage(err, t('settings.localAi.genericError')));
    } finally {
      setImportPicking(null);
    }
  }

  async function confirmImport() {
    if (!importTarget || !importFolder || !localAiApi || modelBusy) return;
    const target = importTarget;
    const folder = importFolder;
    setImportTarget(null);
    setImportFolder(null);
    await runModelAction(
      target.id,
      () => localAiApi.importPackage(target.id, folder),
      t('settings.localAi.installedNotice', { model: target.model }),
    );
  }

  async function confirmRemove() {
    if (!removeTarget || !localAiApi || modelBusy) return;
    const target = removeTarget;
    setRemoveTarget(null);
    await runModelAction(
      target.id,
      () => localAiApi.remove(target.id),
      t('settings.localAi.removedNotice', { model: target.model }),
    );
  }

  const themeOptions: SegmentedProps<ThemePreference>['options'] = [
    { value: 'system', label: t('settings.theme.system'), icon: <SystemThemeIcon size={16} /> },
    { value: 'light', label: t('settings.theme.light'), icon: <LightThemeIcon size={16} /> },
    { value: 'dark', label: t('settings.theme.dark'), icon: <DarkThemeIcon size={16} /> },
  ];

  const languageOptions: SelectOption<LocalePreference>[] = [
    { value: 'system', label: t('settings.language.system') },
    { value: 'en', label: t('settings.language.en') },
    { value: 'km', label: t('settings.language.km') },
  ];

  const resolvedThemeWord =
    resolvedTheme === 'light' ? t('settings.theme.light') : t('settings.theme.dark');
  const resolvedLanguageWord =
    locale === 'km' ? t('settings.language.km') : t('settings.language.en');

  const words = search.trim().toLowerCase().split(/\s+/);
  const sections = SETTINGS_SECTIONS.filter(
    ({ id, terms }) =>
      (id === 'general' || (id === 'local-ai' ? Boolean(localAiApi) : Boolean(agentSettings))) &&
      words.every((word) => `${id} ${terms}`.includes(word)),
  );

  function selectSection(section: SettingsSectionId) {
    setActiveSection(section);
    setSearch('');
  }

  const connectionLabel = agentSettings?.connected
    ? t('settings.agents.connected')
    : agentSettings?.serverReachable
      ? t('settings.server.noProjectStatus')
      : t('settings.server.notConnected');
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
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={t('settings.title')}
        hideTitle
        size="lg"
        className="kator-settings-dialog"
      >
        <div className="kator-settings">
          <aside className="kator-settings__sidebar">
            <form
              className="kator-settings__search"
              role="search"
              aria-label={t('settings.title')}
              onSubmit={(event) => {
                event.preventDefault();
                if (sections.length === 1) selectSection(sections[0]!.id);
              }}
            >
              <SearchField
                size="lg"
                ariaLabel={t('settings.searchLabel')}
                placeholder={t('settings.searchPlaceholder')}
                value={search}
                onValueChange={setSearch}
              />
            </form>
            <nav className="kator-settings__nav" aria-label={t('settings.sectionsLabel')}>
              {SETTINGS_GROUPS.map((group) => {
                const groupSections = sections.filter((section) => section.group === group);
                if (groupSections.length === 0) return null;
                return (
                  <div key={group} className="kator-settings__nav-group">
                    <p className="kator-settings__nav-label" aria-hidden="true">
                      {t(SETTINGS_GROUP_KEYS[group])}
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
                          ) : section.id === 'local-ai' ? (
                            <CpuIcon size={16} />
                          ) : (
                            <TerminalIcon size={16} />
                          )}
                          {t(section.labelKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
              {sections.length === 0 ? (
                <p className="kator-settings__hint" role="status">
                  {t('settings.noMatches')}
                </p>
              ) : null}
            </nav>
            <nav
              className="kator-settings__nav kator-settings__links"
              aria-label={t('settings.resourcesGroup')}
            >
              <p className="kator-settings__nav-label" aria-hidden="true">
                {t('settings.resourcesGroup')}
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
                  {t('settings.section.general')}
                </h3>
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">{t('settings.appearance')}</h4>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">{t('settings.theme')}</span>
                      <span className="kator-muted">
                        {themePreference === 'system'
                          ? t('settings.theme.followingSystem', {
                              theme: resolvedThemeWord.toLowerCase(),
                            })
                          : t('settings.theme.appliesAcross')}
                      </span>
                    </div>
                    <Segmented
                      ariaLabel={t('settings.theme')}
                      size="lg"
                      fit="content"
                      value={themePreference}
                      options={themeOptions}
                      onChange={onThemePreferenceChange}
                    />
                  </div>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">{t('settings.language')}</span>
                      <span className="kator-muted">
                        {localePreference === 'system'
                          ? t('settings.language.followingSystem', {
                              language: resolvedLanguageWord,
                            })
                          : t('settings.language.appliesAcross')}
                      </span>
                    </div>
                    <Select
                      ariaLabel={t('settings.language')}
                      size="md"
                      value={localePreference}
                      options={languageOptions}
                      onChange={onLocalePreferenceChange}
                    />
                  </div>
                </div>
              </section>
            ) : null}

            {activeSection === 'server' && agentSettings ? (
              <section className="kator-settings__section" aria-labelledby="kator-settings-server">
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-server" className="kator-settings__section-title">
                    {t('settings.section.server')}
                  </h3>
                  <StatusBadge
                    tone={agentSettings.connected ? 'success' : 'neutral'}
                    label={connectionLabel}
                  />
                </div>
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">{t('settings.server.groupTitle')}</h4>
                  <p className="kator-settings__hint">{t('settings.server.hint')}</p>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">
                        {t('settings.server.address')}
                      </span>
                      <span className="kator-muted">
                        {agentSettings.serverUrl || t('settings.server.notRunning')}
                      </span>
                    </div>
                  </div>
                  {!agentSettings.connected ? (
                    agentSettings.serverReachable ? (
                      <p className="kator-settings__hint">{t('settings.server.openProject')}</p>
                    ) : (
                      <p className="kator-settings__hint">{t('settings.server.notAnswering')}</p>
                    )
                  ) : null}
                </div>
              </section>
            ) : null}

            {activeSection === 'agents' && agentSettings ? (
              <section className="kator-settings__section" aria-labelledby="kator-settings-agents">
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-agents" className="kator-settings__section-title">
                    {t('settings.section.providers')}
                  </h3>
                  <StatusBadge
                    tone={agentSettings.connected ? 'success' : 'neutral'}
                    label={connectionLabel}
                  />
                </div>
                {!agentSettings.connected ? (
                  <p className="kator-settings__hint">{t('settings.providers.openProject')}</p>
                ) : agentSettings.providerOptions.length > 0 && provider ? (
                  <>
                    <div className="kator-settings__group">
                      <h4 className="kator-settings__group-title">
                        {t('settings.providers.agentGroup')}
                      </h4>
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">
                            {t('settings.agents.provider')}
                          </span>
                          <span className="kator-muted">{t(PROVIDER_SUMMARY_KEYS[provider])}</span>
                        </div>
                        <Select
                          ariaLabel={t('agent.providerAria')}
                          size="md"
                          value={provider}
                          options={agentSettings.providerOptions}
                          disabled={agentLocked}
                          onChange={(next) => agentSettings.onProviderChange?.(next)}
                        />
                      </div>
                      <label className="kator-field">
                        <span className="kator-settings__row-label">
                          {t('settings.agents.model')}
                        </span>
                        <Input
                          ariaLabel={t('settings.agents.model')}
                          size="md"
                          value={agentSettings.model}
                          placeholder={t('agent.model.providerDefault')}
                          disabled={agentLocked}
                          onValueChange={(value) => agentSettings.onModelChange?.(value)}
                        />
                        <span className="kator-settings__hint">
                          {provider === 'mock'
                            ? t('settings.providers.mockModel')
                            : `${selectedModelOption ? `${selectedModelOption.label} · ` : ''}${t('settings.providers.modelHint', { provider: providerLabel })}`}
                        </span>
                      </label>
                      {reasoningOptions.length > 0 ? (
                        <div className="kator-settings__row">
                          <div className="kator-settings__row-copy">
                            <span className="kator-settings__row-label">
                              {t('agent.reasoning')}
                            </span>
                            <span className="kator-muted">
                              {t('settings.providers.reasoningHint', { provider: providerLabel })}
                            </span>
                          </div>
                          <Select
                            ariaLabel={t('agent.reasoning')}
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
                    <p className="kator-settings__hint">{t('settings.providers.applyHint')}</p>
                    {agentSettings.busyReason ? (
                      <Notice tone="warning">{agentSettings.busyReason}</Notice>
                    ) : null}
                  </>
                ) : (
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.providers.noneTitle')}
                    </h4>
                    <p className="kator-settings__hint">{t('settings.providers.noneInstall')}</p>
                    <p className="kator-settings__hint">{t('settings.providers.noneSignIn')}</p>
                  </div>
                )}
              </section>
            ) : null}

            {activeSection === 'local-ai' && localAiApi ? (
              <section
                className="kator-settings__section"
                aria-labelledby="kator-settings-local-ai"
              >
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-local-ai" className="kator-settings__section-title">
                    {t('settings.section.localAi')}
                  </h3>
                  {modelsLoading ? (
                    <span className="kator-settings__hint" role="status">
                      {t('settings.localAi.reading')}
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(modelBusy)}
                      onClick={() => void loadLocalModels()}
                    >
                      {t('settings.localAi.refresh')}
                    </Button>
                  )}
                </div>
                <p className="kator-settings__hint">{t('settings.localAi.offlineHint')}</p>
                {modelsError ? <InlineError>{modelsError}</InlineError> : null}
                {modelsNotice ? <Notice tone="info">{modelsNotice}</Notice> : null}
                {localModels ? (
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.localAi.modelsGroup')}
                    </h4>
                    <div className="kator-local-models">
                      {localModels.models.map((status) => {
                        const pkg = status.package;
                        const installed = status.state === 'installed';
                        const invalid = status.state === 'invalid';
                        const unmanaged = status.state === 'unmanaged';
                        const experimental =
                          pkg.acceptance === 'pending' || pkg.distribution !== 'cleared';
                        const canInstall = pkg.installable && !installed && !invalid && !unmanaged;
                        const busy = modelBusy === pkg.id;
                        return (
                          <div
                            key={pkg.id}
                            className="kator-local-model"
                            data-model-id={pkg.id}
                            data-state={status.state}
                          >
                            <div className="kator-local-model__copy">
                              <span className="kator-settings__row-label">{pkg.capability}</span>
                              <span className="kator-local-model__name">{pkg.model}</span>
                              <span className="kator-settings__hint">
                                {modelSizeLabel(pkg.totalBytes)} · {pkg.license}
                                {pkg.licenseNote ? ` · ${pkg.licenseNote}` : ''}
                              </span>
                              {pkg.distribution === 'unresolved' ? (
                                <span className="kator-settings__hint">
                                  {t('settings.localAi.unresolvedRights')}
                                </span>
                              ) : null}
                              {status.problem ? (
                                <span className="kator-local-model__problem" role="status">
                                  {status.problem}
                                </span>
                              ) : null}
                              {busy ? (
                                <span className="kator-settings__hint" role="status">
                                  {installed
                                    ? t('settings.localAi.verifyingFiles')
                                    : t('settings.localAi.installingFiles')}
                                </span>
                              ) : null}
                            </div>
                            <div className="kator-local-model__actions">
                              {installed ? (
                                <StatusBadge
                                  tone="success"
                                  icon={<CheckIcon size={12} />}
                                  label={t('settings.localAi.status.installed')}
                                />
                              ) : null}
                              {invalid ? (
                                <StatusBadge
                                  tone="warning"
                                  icon={<AlertTriangleIcon size={12} />}
                                  label={t('settings.localAi.status.needsAttention')}
                                />
                              ) : null}
                              {unmanaged ? (
                                <StatusBadge
                                  tone="warning"
                                  icon={<AlertTriangleIcon size={12} />}
                                  label={t('settings.localAi.status.unmanaged')}
                                />
                              ) : null}
                              {experimental ? (
                                <StatusBadge
                                  tone="warning"
                                  label={t('settings.localAi.status.experimental')}
                                />
                              ) : null}
                              {!installed && !invalid && !unmanaged && !pkg.installable ? (
                                <StatusBadge
                                  tone="neutral"
                                  label={t('settings.localAi.status.unavailable')}
                                />
                              ) : null}
                              {!installed &&
                              !invalid &&
                              !unmanaged &&
                              pkg.installable &&
                              !experimental ? (
                                <StatusBadge
                                  tone="neutral"
                                  label={t('settings.localAi.status.notInstalled')}
                                />
                              ) : null}
                              {installed ? (
                                <>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={Boolean(modelBusy)}
                                    onClick={() =>
                                      void runModelAction(
                                        pkg.id,
                                        () => localAiApi.verify(pkg.id),
                                        t('settings.localAi.verifiedNotice', { model: pkg.model }),
                                      )
                                    }
                                  >
                                    {t('settings.localAi.verifyBtn')}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={Boolean(modelBusy)}
                                    onClick={() => setRemoveTarget(pkg)}
                                  >
                                    {t('settings.localAi.removeBtn')}
                                  </Button>
                                </>
                              ) : null}
                              {invalid && status.owned ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={Boolean(modelBusy)}
                                  onClick={() => setRemoveTarget(pkg)}
                                >
                                  {t('settings.localAi.removeFilesBtn')}
                                </Button>
                              ) : null}
                              {canInstall &&
                              pkg.id === 'whisper-large-v3-turbo' &&
                              localAiApi?.downloadWhisper ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  data-agent-confirm="Downloads Whisper from Hugging Face and installs it locally"
                                  disabled={Boolean(modelBusy)}
                                  onClick={() =>
                                    void runModelAction(
                                      pkg.id,
                                      localAiApi.downloadWhisper!,
                                      t('settings.localAi.installedNotice', { model: pkg.model }),
                                    )
                                  }
                                >
                                  {t('settings.localAi.downloadWhisper', {
                                    size: formatDiskBytes(pkg.totalBytes),
                                  })}
                                </Button>
                              ) : null}
                              {canInstall ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={Boolean(modelBusy || importPicking)}
                                  onClick={() => void chooseImportFolder(pkg)}
                                >
                                  {t('settings.localAi.installFromFolderBtn')}
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="kator-settings__hint kator-local-models__storage">
                      {t('settings.localAi.storageLabel')}
                      <bdi>{localModels.storageDir}</bdi>
                      {localModels.diskFreeBytes !== null
                        ? t('settings.localAi.diskFreeSuffix', {
                            size: formatDiskBytes(localModels.diskFreeBytes),
                          })
                        : ''}
                    </p>
                  </div>
                ) : !modelsLoading && !modelsError ? (
                  <Button size="sm" variant="secondary" onClick={() => void loadLocalModels()}>
                    {t('settings.localAi.loadModelsBtn')}
                  </Button>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
      </Modal>

      {importTarget && localAiApi ? (
        <Modal
          open
          onClose={() => {
            if (!modelBusy) {
              setImportTarget(null);
              setImportFolder(null);
            }
          }}
          title={t('settings.localAi.installModalTitle', { model: importTarget.model })}
          description={t('settings.localAi.installModalDesc')}
          size="lg"
          className="kator-browser-dialog kator-import-dialog"
          footer={
            <>
              <span className="kator-modal__spacer kator-settings__hint" role="status">
                {modelBusy
                  ? t('settings.localAi.installingFiles')
                  : importFolder
                    ? t('settings.localAi.folderStatus', { folder: importFolder })
                    : ''}
              </span>
              {desktopAvailable ? (
                <Button
                  variant="secondary"
                  disabled={Boolean(modelBusy || importPicking)}
                  onClick={() => void chooseImportFolder(importTarget)}
                >
                  {t('settings.localAi.chooseAnotherFolderBtn')}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                disabled={Boolean(modelBusy)}
                onClick={() => {
                  setImportTarget(null);
                  setImportFolder(null);
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={Boolean(modelBusy) || !importFolder}
                data-agent-confirm="Installs this verified model package into Kator's local model folder"
                onClick={() => void confirmImport()}
              >
                {t('settings.localAi.installAndVerifyBtn')}
              </Button>
            </>
          }
        >
          {desktopAvailable ? (
            <p className="kator-settings__hint">{t('settings.localAi.nativeFolderHint')}</p>
          ) : (
            <FileBrowser
              listFolder={localAiApi.listFolder}
              mode="folder"
              disabled={Boolean(modelBusy)}
              onFolderChange={setImportFolder}
            />
          )}
        </Modal>
      ) : null}

      {removeTarget ? (
        <Modal
          open
          onClose={() => {
            if (!modelBusy) setRemoveTarget(null);
          }}
          title={t('settings.localAi.removeModalTitle', { model: removeTarget.model })}
          description={t('settings.localAi.removeModalDesc')}
          size="sm"
          footer={
            <>
              <Button
                variant="ghost"
                disabled={Boolean(modelBusy)}
                onClick={() => setRemoveTarget(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={Boolean(modelBusy)}
                data-agent-confirm="Removes the installed local model files from this computer"
                onClick={() => void confirmRemove()}
              >
                {t('settings.localAi.removeModalBtn')}
              </Button>
            </>
          }
        >
          <p className="kator-settings__hint">{t('settings.localAi.removeModalHint')}</p>
        </Modal>
      ) : null}
    </>
  );
}
