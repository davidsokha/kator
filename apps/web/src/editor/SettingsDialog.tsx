import { ModelPicker } from './AgentChatPanel.js';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  LocalModelPackage,
  LocalModelsResponse,
  ProviderKind,
  ProviderModelOption,
  ProviderReasoningOption,
} from '@kator/contracts';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import type { DesktopUpdate } from '../desktop-update.js';
import { useI18n, type LocalePreference, type MessageKey } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  CpuIcon,
  DarkThemeIcon,
  InfoIcon,
  LightThemeIcon,
  SlidersIcon,
  SystemThemeIcon,
  TerminalIcon,
  TranslateIcon,
} from '../ui/icons.js';
import {
  Button,
  InlineError,
  LinkButton,
  Modal,
  Notice,
  Progress,
  SearchField,
  Segmented,
  Select,
  StatusBadge,
  type SegmentedProps,
  type SelectOption,
} from '../ui/primitives.js';
import type { ResolvedTheme, ThemePreference } from '../ui/theme.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { UpdateSettings } from './UpdateSettings.js';
import { UploadsSettings, type UploadsApi } from './UploadsSettings.js';
import {
  ProviderCheck,
  ProviderList,
  useProviderAccounts,
  type ProviderAccountsApi,
} from './ProviderList.js';

export type { UploadsApi };

export type SettingsSectionId = 'general' | 'agents' | 'local-ai' | 'about';

/** Server-backed model management actions surfaced in Settings → Local AI. */
export interface LocalAiApi {
  readonly kramaReady?: () => Promise<boolean | undefined>;
  readonly list: () => Promise<LocalModelsResponse>;
  readonly downloadModel?: (modelId: string) => Promise<LocalModelsResponse>;
  readonly cancelDownload?: (modelId: string) => Promise<LocalModelsResponse>;
  readonly importPackage: (modelId: string, sourceDir: string) => Promise<LocalModelsResponse>;
  readonly verify: (modelId: string) => Promise<LocalModelsResponse>;
  readonly remove: (modelId: string) => Promise<LocalModelsResponse>;
  readonly listFolder: ListFolder;
}

type SettingsGroup = 'Preferences' | 'Agents' | 'Resources';

const SETTINGS_GROUP_KEYS: Record<SettingsGroup, MessageKey> = {
  Preferences: 'settings.preferencesGroup',
  Agents: 'settings.group.agents',
  Resources: 'settings.resourcesGroup',
};

const SETTINGS_GROUPS: readonly SettingsGroup[] = ['Preferences', 'Agents', 'Resources'];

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
    id: 'agents',
    label: 'Providers',
    labelKey: 'settings.section.providers',
    group: 'Agents',
    terms: 'agent provider model codex claude mock',
  },
  {
    id: 'about',
    label: 'About',
    labelKey: 'settings.section.about',
    group: 'Resources',
    terms:
      'about kator version update license mit privacy github អំពី កំណែ បច្ចុប្បន្នភាព ឯកជនភាព អាជ្ញាប័ណ្ណ',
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
  /** The providers that are turned on. */
  readonly providerOptions: readonly SelectOption<ProviderKind>[];
  /** Every provider found on this computer, including those turned off. */
  readonly installedProviders?: readonly SelectOption<ProviderKind>[] | undefined;
  /** Every provider Kator supports, with its name. */
  readonly knownProviders?: readonly SelectOption<ProviderKind>[] | undefined;
  readonly disabledProviders?: readonly ProviderKind[] | undefined;
  readonly accountsApi?: ProviderAccountsApi | undefined;
  readonly onProviderEnabledChange?:
    ((provider: ProviderKind, enabled: boolean) => void) | undefined;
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

export type PreviewProxyMode = 'proxy' | 'original';

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly initialSection?: SettingsSectionId | undefined;
  readonly onClose: () => void;
  readonly themePreference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
  readonly onThemePreferenceChange: (preference: ThemePreference) => void;
  readonly previewProxyMode?: PreviewProxyMode | undefined;
  readonly onPreviewProxyModeChange?: ((mode: PreviewProxyMode) => void) | undefined;
  readonly localePreference?: LocalePreference | undefined;
  readonly onLocalePreferenceChange?: ((preference: LocalePreference) => void) | undefined;
  readonly translationPicker?: import('./use-translation-model.js').TranslationModel;
  readonly agentSettings?: AgentSettingsConfig | undefined;
  readonly localAiApi?: LocalAiApi | undefined;
  readonly uploadsApi?: UploadsApi | undefined;
  /** Present only in the desktop app. */
  readonly desktopUpdate?: DesktopUpdate | null | undefined;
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
  previewProxyMode = 'proxy',
  onPreviewProxyModeChange,
  localePreference: localePreferenceProp,
  onLocalePreferenceChange: onLocalePreferenceChangeProp,
  translationPicker,
  agentSettings,
  localAiApi,
  uploadsApi,
  desktopUpdate,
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
  const contentRef = useRef<HTMLDivElement>(null);

  const [kramaReady, setKramaReady] = useState<boolean>();
  const [localModels, setLocalModels] = useState<LocalModelsResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);
  const [modelBusy, setModelBusy] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const downloadingRef = useRef<string | null>(null);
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
      const [models, ready] = await Promise.all([
        localAiApi.list(),
        localAiApi.kramaReady?.().catch(() => undefined),
      ]);
      setKramaReady(ready);
      setLocalModels(models);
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
    download = false,
  ) {
    if (!localAiApi) return;
    setModelBusy(modelId);
    setModelsError(null);
    setModelsNotice(null);
    if (download) {
      downloadingRef.current = modelId;
      setDownloadingId(modelId);
      setCancelRequested(false);
    }
    try {
      const result = await action();
      downloadingRef.current = null;
      if (modelId === 'krama-km')
        setKramaReady(await localAiApi.kramaReady?.().catch(() => undefined));
      setLocalModels(result);
      setModelsNotice(successMessage);
    } catch (err) {
      downloadingRef.current = null;
      const message = modelErrorMessage(err, t('settings.localAi.genericError'));
      if (err instanceof Error && err.message.startsWith('MODEL_CANCELLED')) {
        setModelsNotice(message);
        void localAiApi
          .list()
          .then(setLocalModels)
          .catch(() => undefined);
      } else setModelsError(message);
    } finally {
      downloadingRef.current = null;
      setDownloadingId(null);
      setModelBusy(null);
    }
  }

  // Measured progress: poll the server's byte count while a download request is open.
  useEffect(() => {
    if (!downloadingId || !localAiApi) return;
    let stopped = false;
    const timer = window.setInterval(() => {
      void localAiApi
        .list()
        .then((result) => {
          if (!stopped && downloadingRef.current === downloadingId) setLocalModels(result);
        })
        .catch(() => undefined);
    }, 750);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [downloadingId, localAiApi]);

  async function cancelDownload(modelId: string) {
    if (!localAiApi?.cancelDownload) return;
    setCancelRequested(true);
    setModelsError(null);
    try {
      await localAiApi.cancelDownload(modelId);
    } catch (err) {
      setCancelRequested(false);
      setModelsError(modelErrorMessage(err, t('settings.localAi.genericError')));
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

  const displayedSection =
    sections.length === 0 || sections.some((section) => section.id === activeSection)
      ? activeSection
      : sections[0]!.id;

  function selectSection(section: SettingsSectionId) {
    setActiveSection(section);
    setSearch('');
    contentRef.current?.scrollTo?.({ top: 0 });
  }

  function handleNavKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('.kator-settings__nav-item'),
    );
    const currentIndex = items.indexOf(event.target as HTMLButtonElement);
    if (items.length === 0 || currentIndex === -1) return;
    event.preventDefault();
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (currentIndex + 1) % items.length
            : (currentIndex - 1 + items.length) % items.length;
    items[nextIndex]?.focus();
  }

  const provider = agentSettings?.provider ?? null;
  const installedProviders =
    agentSettings?.installedProviders ?? agentSettings?.providerOptions ?? [];
  const accountsState = useProviderAccounts(
    agentSettings?.accountsApi,
    open && displayedSection === 'agents',
  );
  // A CLI that is installed but signed out is listed too, so the person can sign in here.
  const providerRows = (agentSettings?.knownProviders ?? installedProviders).filter(
    (option) =>
      installedProviders.some((entry) => entry.value === option.value) ||
      accountsState.accounts?.some((entry) => entry.provider === option.value),
  );
  const isMissing = (kind: ProviderKind) =>
    accountsState.accounts?.some((entry) => entry.provider === kind && entry.install !== null) ??
    false;
  const providerGroups = [
    {
      title: t('settings.providers.installedGroup'),
      rows: providerRows.filter((option) => !isMissing(option.value)),
    },
    {
      title: t('settings.providers.notInstalledGroup'),
      rows: providerRows.filter((option) => isMissing(option.value)),
    },
  ].filter((group) => group.rows.length > 0);
  const agentLocked = Boolean(agentSettings?.busyReason);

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
                size="sm"
                ariaLabel={t('settings.searchLabel')}
                placeholder={t('settings.searchPlaceholder')}
                value={search}
                onValueChange={setSearch}
              />
            </form>
            <nav
              className="kator-settings__nav"
              aria-label={t('settings.sectionsLabel')}
              onKeyDown={handleNavKeyDown}
            >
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
                          aria-current={displayedSection === section.id ? 'page' : undefined}
                          onClick={() => selectSection(section.id)}
                        >
                          {section.id === 'general' ? (
                            <SlidersIcon size={16} />
                          ) : section.id === 'local-ai' ? (
                            <CpuIcon size={16} />
                          ) : section.id === 'about' ? (
                            <InfoIcon size={16} />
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

          <div ref={contentRef} className="kator-settings__content">
            {displayedSection === 'general' ? (
              <section
                key="general"
                className="kator-settings__section"
                aria-labelledby="kator-settings-general"
              >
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
                {onPreviewProxyModeChange ? (
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">Playback &amp; scrubbing</h4>
                    <div className="kator-settings__row">
                      <div className="kator-settings__row-copy">
                        <span className="kator-settings__row-label">Preview quality</span>
                        <span className="kator-muted">
                          {previewProxyMode === 'proxy'
                            ? 'Uses 540p preview proxies and scrub thumbnails for smooth editing.'
                            : 'Plays and scrubs original media directly at full resolution.'}
                        </span>
                      </div>
                      <Segmented
                        ariaLabel="Preview quality"
                        size="lg"
                        fit="content"
                        value={previewProxyMode}
                        options={[
                          { value: 'proxy' as const, label: 'Proxy (fast)' },
                          { value: 'original' as const, label: 'Full quality' },
                        ]}
                        onChange={onPreviewProxyModeChange}
                      />
                    </div>
                  </div>
                ) : null}
                {uploadsApi ? <UploadsSettings api={uploadsApi} /> : null}
              </section>
            ) : null}

            {displayedSection === 'agents' && agentSettings ? (
              <section className="kator-settings__section" aria-labelledby="kator-settings-agents">
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-agents" className="kator-settings__section-title">
                    {t('settings.section.providers')}
                  </h3>
                  {agentSettings.accountsApi ? <ProviderCheck state={accountsState} /> : null}
                </div>
                {providerRows.length > 0 ? (
                  <>
                    {providerGroups.map((group) => (
                      <div key={group.title} className="kator-settings__group">
                        <h4 className="kator-settings__group-title">{group.title}</h4>
                        <ProviderList
                          label={group.title}
                          providers={group.rows}
                          state={accountsState}
                          disabledProviders={agentSettings.disabledProviders ?? []}
                          locked={agentLocked}
                          onEnabledChange={agentSettings.onProviderEnabledChange}
                        />
                      </div>
                    ))}
                    {installedProviders.length > 0 && !provider ? (
                      <p className="kator-settings__hint">{t('agent.allProvidersOffDesc')}</p>
                    ) : null}
                    {provider && agentSettings.onProviderChange && agentSettings.onModelChange && (
                      <div className="kator-settings__group">
                        <h4 className="kator-settings__group-title">
                          {t('settings.providers.defaults')}
                        </h4>
                        <div className="kator-settings__row">
                          <span className="kator-settings__row-heading">
                            <span className="kator-provider-row__icon" aria-hidden="true">
                              <TerminalIcon size={18} />
                            </span>
                            <span className="kator-settings__row-label">
                              {t('settings.providers.agentGroup')}
                            </span>
                          </span>
                          <ModelPicker
                            provider={provider}
                            providerOptions={agentSettings.providerOptions}
                            model={agentSettings.model}
                            modelOptions={agentSettings.modelOptions}
                            reasoningEffort={agentSettings.reasoningEffort}
                            onProviderChange={agentSettings.onProviderChange}
                            onModelChange={agentSettings.onModelChange}
                            onReasoningChange={agentSettings.onReasoningChange}
                            isRunning={agentLocked}
                            settingsRow
                          />
                        </div>
                        {translationPicker ? (
                          <div className="kator-settings__row">
                            <span className="kator-settings__row-heading">
                              <span className="kator-provider-row__icon" aria-hidden="true">
                                <TranslateIcon size={18} />
                              </span>
                              <span className="kator-settings__row-label">
                                {t('settings.providers.translation')}
                              </span>
                            </span>
                            <ModelPicker
                              {...translationPicker}
                              isRunning={agentLocked}
                              settingsRow
                              hint={[
                                t('settings.providers.translationHint', {
                                  destination: translationPicker.destination,
                                }),
                                translationPicker.mayTrain
                                  ? t('settings.providers.translationFree')
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            />
                          </div>
                        ) : (
                          <div className="kator-settings__row">
                            <span className="kator-settings__row-heading">
                              <span className="kator-provider-row__icon" aria-hidden="true">
                                <TranslateIcon size={18} />
                              </span>
                              <span className="kator-settings__row-label">
                                {t('settings.providers.translation')}
                              </span>
                            </span>
                            <span className="kator-muted">
                              {t('settings.providers.translationNeeds')}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                    {agentSettings.busyReason ? (
                      <Notice tone="warning">{agentSettings.busyReason}</Notice>
                    ) : null}
                  </>
                ) : !agentSettings.connected ? (
                  <p className="kator-settings__hint">
                    {t(
                      agentSettings.serverReachable
                        ? 'settings.providers.openProject'
                        : 'settings.server.notAnswering',
                    )}
                  </p>
                ) : (
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.providers.noneTitle')}
                    </h4>
                    <p className="kator-settings__hint">{t('settings.providers.noneInstall')}</p>
                  </div>
                )}
              </section>
            ) : null}

            {displayedSection === 'about' ? (
              <section className="kator-settings__section" aria-labelledby="kator-settings-about">
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-about" className="kator-settings__section-title">
                    {t('settings.section.about')}
                  </h3>
                </div>
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">{t('settings.about.appGroup')}</h4>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">
                        {t('settings.about.appTitle')}
                      </span>
                      <span className="kator-muted">
                        {desktopUpdate
                          ? t('settings.about.appVersion', {
                              version: desktopUpdate.status.currentVersion,
                            })
                          : t('settings.about.appDesc')}
                      </span>
                    </div>
                  </div>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">
                        {t('settings.about.sourceLabel')}
                      </span>
                      <span className="kator-muted">{t('settings.about.sourceDesc')}</span>
                    </div>
                    <LinkButton
                      href="https://github.com/davidsokha/kator"
                      target="_blank"
                      rel="noreferrer"
                      size="sm"
                      variant="secondary"
                    >
                      {t('settings.about.viewBtn')}
                    </LinkButton>
                  </div>
                </div>
                {desktopUpdate ? <UpdateSettings update={desktopUpdate} /> : null}
                <div className="kator-settings__group">
                  <h4 className="kator-settings__group-title">{t('settings.about.legalGroup')}</h4>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">
                        {t('settings.about.privacyLabel')}
                      </span>
                      <span className="kator-muted">{t('settings.about.privacyDesc')}</span>
                    </div>
                    <LinkButton
                      href="https://github.com/davidsokha/kator/blob/main/PRIVACY.md"
                      target="_blank"
                      rel="noreferrer"
                      size="sm"
                      variant="secondary"
                    >
                      {t('settings.about.viewBtn')}
                    </LinkButton>
                  </div>
                  <div className="kator-settings__row">
                    <div className="kator-settings__row-copy">
                      <span className="kator-settings__row-label">
                        {t('settings.about.licenseLabel')}
                      </span>
                      <span className="kator-muted">{t('settings.about.licenseDesc')}</span>
                    </div>
                    <LinkButton
                      href="https://github.com/davidsokha/kator/blob/main/LICENSE"
                      target="_blank"
                      rel="noreferrer"
                      size="sm"
                      variant="secondary"
                    >
                      {t('settings.about.viewBtn')}
                    </LinkButton>
                  </div>
                </div>
              </section>
            ) : null}

            {displayedSection === 'local-ai' && localAiApi ? (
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
                      {kramaReady !== undefined &&
                        !localModels.models.some((m) => m.package.id === 'krama-km') && (
                          <div className="kator-local-model" data-model-id="krama-preview">
                            <div className="kator-local-model__copy">
                              <div className="kator-local-model__title">
                                <span className="kator-settings__row-label">
                                  {t('settings.localAi.krama')}
                                </span>
                                <StatusBadge
                                  tone={kramaReady ? 'success' : 'warning'}
                                  label={
                                    kramaReady
                                      ? t('settings.localAi.kramaReady')
                                      : t('settings.localAi.status.unavailable')
                                  }
                                />
                              </div>
                              <span className="kator-local-model__meta">
                                {t('transcript.krama.preview')} ·{' '}
                                {kramaReady
                                  ? t('settings.localAi.kramaUsage')
                                  : t('transcript.krama.missing')}
                              </span>
                            </div>
                          </div>
                        )}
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
                              <div className="kator-local-model__title">
                                <span className="kator-settings__row-label">
                                  {pkg.id === 'krama-km'
                                    ? t('settings.localAi.krama')
                                    : pkg.capability}
                                </span>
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
                              </div>
                              <span className="kator-local-model__meta">
                                <span className="kator-local-model__name">{pkg.model}</span>
                                {' · '}
                                {pkg.license}
                                {pkg.licenseNote ? ` · ${pkg.licenseNote}` : ''}
                              </span>
                              {pkg.id === 'krama-km' && (
                                <span className="kator-settings__hint">
                                  {installed && kramaReady === false
                                    ? t('transcript.krama.missing')
                                    : t('settings.localAi.kramaUsage')}
                                </span>
                              )}
                              {pkg.distribution === 'unresolved' ? (
                                <span className="kator-settings__hint">
                                  {t('settings.localAi.unresolvedRights')}
                                </span>
                              ) : null}
                              {pkg.id === 'voxpocket-cuda' ? (
                                <span className="kator-settings__hint">
                                  {t('settings.localAi.cudaVoiceHint')}
                                </span>
                              ) : null}
                              {status.problem ? (
                                <span className="kator-local-model__problem" role="status">
                                  {status.problem}
                                </span>
                              ) : null}
                              {busy && downloadingId === pkg.id ? (
                                <div className="kator-local-model__progress">
                                  {status.activity?.phase === 'downloading' ? (
                                    <Progress
                                      ariaLabel={t('settings.localAi.downloadingAria', {
                                        model: pkg.model,
                                      })}
                                      label={t('settings.localAi.downloadProgress', {
                                        received: formatDiskBytes(status.activity.receivedBytes),
                                        total: formatDiskBytes(status.activity.totalBytes),
                                      })}
                                      value={
                                        (100 * status.activity.receivedBytes) /
                                        Math.max(1, status.activity.totalBytes)
                                      }
                                    />
                                  ) : (
                                    <Progress
                                      ariaLabel={t('settings.localAi.downloadingAria', {
                                        model: pkg.model,
                                      })}
                                      label={
                                        status.activity?.phase === 'verifying'
                                          ? t('settings.localAi.verifyingDownload')
                                          : t('settings.localAi.startingDownload')
                                      }
                                      value={null}
                                    />
                                  )}
                                </div>
                              ) : busy ? (
                                <span className="kator-settings__hint" role="status">
                                  {installed
                                    ? t('settings.localAi.verifyingFiles')
                                    : t('settings.localAi.installingFiles')}
                                </span>
                              ) : null}
                            </div>
                            <div className="kator-local-model__actions">
                              {busy && downloadingId === pkg.id ? (
                                status.activity?.phase !== 'verifying' &&
                                localAiApi?.cancelDownload ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={cancelRequested}
                                    onClick={() => void cancelDownload(pkg.id)}
                                  >
                                    {cancelRequested
                                      ? t('settings.localAi.cancellingDownload')
                                      : t('settings.localAi.cancelDownload')}
                                  </Button>
                                ) : null
                              ) : canInstall &&
                                status.downloadable &&
                                localAiApi?.downloadModel ? null : (
                                <span className="kator-local-model__size kator-num">
                                  {formatDiskBytes(pkg.totalBytes)}
                                </span>
                              )}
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
                              status.downloadable &&
                              localAiApi?.downloadModel &&
                              !(busy && downloadingId === pkg.id) ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  data-agent-confirm={
                                    pkg.id === 'krama-km'
                                      ? 'Downloads Krama from Hugging Face and Silero VAD from GitHub and installs them locally'
                                      : pkg.id === 'voxpocket-cuda'
                                        ? 'Downloads this package from Hugging Face and NVIDIA and installs it locally'
                                        : 'Downloads this model from Hugging Face and installs it locally'
                                  }
                                  disabled={Boolean(modelBusy)}
                                  onClick={() =>
                                    void runModelAction(
                                      pkg.id,
                                      () => localAiApi.downloadModel!(pkg.id),
                                      t('settings.localAi.installedNotice', { model: pkg.model }),
                                      true,
                                    )
                                  }
                                >
                                  {t(
                                    pkg.id === 'krama-km'
                                      ? 'settings.localAi.downloadKrama'
                                      : pkg.id === 'voxpocket-cuda'
                                        ? 'settings.localAi.downloadCudaVoice'
                                        : 'settings.localAi.downloadModel',
                                    { size: formatDiskBytes(pkg.downloadBytes ?? pkg.totalBytes) },
                                  )}
                                </Button>
                              ) : null}
                              {canInstall && !(busy && downloadingId === pkg.id) ? (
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
