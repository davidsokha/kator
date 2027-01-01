import { EditModePicker } from './EditModePicker.js';
import { isDesktopShell } from '../desktop-native.js';
import { DesktopWindowControls } from './DesktopWindowControls.js';
import type { EditMode } from './auto-edit.js';
import { ModelPicker } from './AgentChatPanel.js';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type {
  LocalModelId,
  ProviderKind,
  ProviderModelOption,
  ProviderReasoningOption,
} from '@kator/contracts';
import type { DesktopUpdate } from '../desktop-update.js';
import { useI18n, type LocalePreference, type MessageKey } from '../i18n/index.js';
import {
  CloseIcon,
  PencilIcon,
  CpuIcon,
  DarkThemeIcon,
  GraphicsCardIcon,
  GearIcon,
  InfoIcon,
  KeyboardIcon,
  LightThemeIcon,
  LinkIcon,
  ResetIcon,
  SlidersIcon,
  SystemThemeIcon,
  TerminalIcon,
  TranslateIcon,
} from '../ui/icons.js';
import {
  Button,
  IconButton,
  LinkButton,
  Modal,
  Notice,
  SearchField,
  Segmented,
  Select,
  type SegmentedProps,
  type SelectOption,
} from '../ui/primitives.js';
import type { ResolvedTheme, ThemePreference } from '../ui/theme.js';
import { DiagnosticsSettings, type DiagnosticsApi } from './DiagnosticsSettings.js';
import { HardwareSettings, type HardwareApi } from './HardwareSettings.js';
import { LocalModelsSettings, useLocalModelsPreload } from './LocalModelsSettings.js';
import type { LocalAiApi } from './local-models-store.js';
import { ConnectAgentSettings, type OutsideAgentsState } from './OutsideAgents.js';
import { PreviewStorageSettings, type PreviewStorageApi } from './PreviewStorageSettings.js';
import { ShortcutsSettings } from './ShortcutsSettings.js';
import { UpdateSettings } from './UpdateSettings.js';
import { UploadsSettings, type UploadsApi } from './UploadsSettings.js';
import {
  ProviderCheck,
  ProviderList,
  useProviderAccounts,
  type ProviderAccountsApi,
} from './ProviderList.js';

export type { DiagnosticsApi, HardwareApi, LocalAiApi, UploadsApi };

export type SettingsSectionId =
  | 'general'
  | 'edit-mode'
  | 'agents'
  | 'connect'
  | 'local-ai'
  | 'hardware'
  | 'shortcuts'
  | 'maintenance'
  | 'about';

/** Server-backed model management actions surfaced in Settings → Local AI. */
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
      'preferences playback scrubbing preview quality proxy full original video storage cache space 512 mb 2 gb uploaded uploads media files copies remove unused appearance theme system light dark language locale khmer english ការចាក់ ការមើលជាមុន ទំហំផ្ទុក ផ្ទុកឡើង មេឌៀ ទូទៅ រូបរាង ផ្ទៃពណ៌ ប្រព័ន្ធ ភ្លឺ ងងឹត ភាសា ខ្មែរ',
  },
  {
    id: 'local-ai',
    label: 'Local AI',
    labelKey: 'settings.section.localAi',
    group: 'Preferences',
    terms:
      'whisper krama cohere nano crispasr kokoro english voxcpm2 voxpocket pyannote htdemucs pp-ocrv6 nvidia cuda gpu acceleration speed up faster download downloads transcription transcribe transcript subtitles speaker identification separation dub dubbing voices hugging face offline model models install verify remove import folder ocr speech voice storage AI ក្នុងម៉ាស៊ីន ម៉ូដែល',
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    labelKey: 'settings.section.shortcuts',
    group: 'Preferences',
    terms: 'keyboard keys hotkeys keybindings ក្ដារចុច គ្រាប់ចុច ផ្លូវកាត់',
  },
  {
    id: 'agents',
    label: 'Providers',
    labelKey: 'settings.section.providers',
    group: 'Agents',
    terms:
      'agents model models default codex openai chatgpt claude code anthropic opencode antigravity google gemini mock account sign in out log login email plan install cli reasoning translation translate ភ្នាក់ងារ គណនី ចូល ចេញ ដំឡើង បកប្រែ ម៉ូដែល',
  },
  {
    id: 'edit-mode',
    label: 'Edit mode',
    labelKey: 'agent.editMode',
    group: 'Agents',
    terms: 'agent access approval propose edits auto edit full access permissions កែសម្រួល ស្វ័យប្រវត្តិ',
  },
  {
    id: 'connect',
    label: 'Connect an agent',
    labelKey: 'settings.section.connect',
    group: 'Agents',
    terms:
      'mcp server command external outside agent claude code codex cursor disconnect connected ភ្ជាប់ ភ្នាក់ងារ ផ្ដាច់',
  },
  {
    id: 'hardware',
    label: 'Hardware',
    labelKey: 'settings.section.hardware',
    group: 'Resources',
    terms:
      'speed up driver operating computer spec cpu processor gpu graphics card nvidia memory ram storage disk system ផ្នែករឹង កុំព្យូទ័រ អង្គចងចាំ',
  },
  {
    id: 'maintenance',
    label: 'Maintenance',
    labelKey: 'settings.section.maintenance',
    group: 'Resources',
    terms:
      'maintenance diagnostics telemetry privacy report logs clear inspect disk storage local diagnostics ថែទាំ វិនិច្ឆ័យ ឯកជនភាព តេឡេម៉េទ្រី របាយការណ៍ កំណត់ហេតុ សម្អាត',
  },
  {
    id: 'about',
    label: 'About',
    labelKey: 'settings.section.about',
    group: 'Resources',
    terms:
      'kator version updates download automatically test versions restart go back previous release notes source code license mit privacy github អំពី កំណែ បច្ចុប្បន្នភាព ឯកជនភាព អាជ្ញាប័ណ្ណ',
  },
];

export interface AgentSettingsConfig {
  /** Address of the local server, shown read-only because the app connects automatically. */
  readonly serverUrl: string;
  readonly editMode?: EditMode;
  readonly onEditModeChange?: (mode: EditMode) => void;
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
  readonly outsideAgents?: OutsideAgentsState | undefined;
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
  readonly hardwareApi?: HardwareApi | undefined;
  readonly previewStorageApi?: PreviewStorageApi | undefined;
  readonly diagnosticsApi?: DiagnosticsApi | undefined;
  /** Present only in the desktop app. */
  readonly desktopUpdate?: DesktopUpdate | null | undefined;
  readonly onOpenWelcome?: (() => void) | undefined;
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
  hardwareApi,
  previewStorageApi,
  diagnosticsApi,
  desktopUpdate,
  outsideAgents,
  onOpenWelcome,
}: SettingsDialogProps) {
  const { t, locale, preference: contextLocalePreference, setPreference } = useI18n();
  const localePreference = localePreferenceProp ?? contextLocalePreference;
  const onLocalePreferenceChange = onLocalePreferenceChangeProp ?? setPreference;

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [search, setSearch] = useState('');
  const [showModel, setShowModel] = useState<LocalModelId | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  function handleRestoreDefaults() {
    onThemePreferenceChange('system');
    onLocalePreferenceChange('system');
    onPreviewProxyModeChange?.('proxy');
  }

  useLocalModelsPreload(localAiApi, open);

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
    setShowModel(null);
    setSearch('');
  }, [open, initialSection]);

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
    ({ id, label, labelKey, terms }) =>
      (id === 'general' ||
        id === 'shortcuts' ||
        Boolean(
          id === 'edit-mode'
            ? agentSettings?.onEditModeChange
            : id === 'local-ai'
              ? localAiApi
              : id === 'hardware'
                ? hardwareApi
                : id === 'maintenance'
                  ? diagnosticsApi
                  : id === 'connect'
                    ? outsideAgents
                    : agentSettings,
        )) &&
      words.every((word) => `${id} ${label} ${t(labelKey)} ${terms}`.toLowerCase().includes(word)),
  );

  const displayedSection =
    sections.length === 0 || sections.some((section) => section.id === activeSection)
      ? activeSection
      : sections[0]!.id;

  function selectSection(section: SettingsSectionId) {
    setActiveSection(section);
    setShowModel(null);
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
          {isDesktopShell() ? (
            <div className="kator-settings__window-controls">
              <DesktopWindowControls theme={resolvedTheme} syncBackground={false} />
            </div>
          ) : null}
          <aside className="kator-settings__sidebar">
            <form
              ref={searchRef}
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
              {search.length === 0 ? (
                <kbd className="kator-settings__search-kbd" aria-hidden="true">
                  /
                </kbd>
              ) : null}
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
                          {section.id === 'edit-mode' ? (
                            <PencilIcon size={16} />
                          ) : section.id === 'general' ? (
                            <SlidersIcon size={16} />
                          ) : section.id === 'local-ai' ? (
                            <CpuIcon size={16} />
                          ) : section.id === 'hardware' ? (
                            <GraphicsCardIcon size={16} />
                          ) : section.id === 'shortcuts' ? (
                            <KeyboardIcon size={16} />
                          ) : section.id === 'connect' ? (
                            <LinkIcon size={16} />
                          ) : section.id === 'maintenance' ? (
                            <GearIcon size={16} />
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

          <div className="kator-settings__main">
            <header className="kator-settings__topbar">
              <div className="kator-settings__breadcrumb">
                <span className="kator-muted">{`${t('settings.title')} /`}</span>
                <span className="kator-settings__breadcrumb-current">
                  {t(
                    (
                      SETTINGS_SECTIONS.find((section) => section.id === displayedSection) ??
                      SETTINGS_SECTIONS[0]!
                    ).labelKey,
                  )}
                </span>
              </div>
              <div className="kator-settings__topbar-actions">
                <Button size="sm" variant="ghost" onClick={handleRestoreDefaults}>
                  <ResetIcon size={16} />
                  {t('settings.restoreDefaults')}
                </Button>
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label={t('common.closeEsc')}
                  title={t('common.closeEsc')}
                  onClick={onClose}
                >
                  <CloseIcon size={16} />
                </IconButton>
              </div>
            </header>
            <div ref={contentRef} className="kator-settings__content">
              {displayedSection === 'shortcuts' ? <ShortcutsSettings /> : null}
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
                    <div className="kator-settings__card">
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">
                            {t('settings.language')}
                          </span>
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
                          icon={<TranslateIcon size={16} />}
                          size="md"
                          value={localePreference}
                          options={languageOptions}
                          onChange={onLocalePreferenceChange}
                        />
                      </div>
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
                    </div>
                  </div>
                  {onPreviewProxyModeChange || previewStorageApi ? (
                    <div className="kator-settings__group">
                      <h4 className="kator-settings__group-title">{t('settings.playback')}</h4>
                      <div className="kator-settings__card">
                        {onPreviewProxyModeChange ? (
                          <div className="kator-settings__row">
                            <div className="kator-settings__row-copy">
                              <span className="kator-settings__row-label">
                                {t('settings.previewQuality')}
                              </span>
                              <span className="kator-muted">
                                {previewProxyMode === 'proxy'
                                  ? t('settings.previewQuality.proxyHint')
                                  : t('settings.previewQuality.originalHint')}
                              </span>
                            </div>
                            <Segmented
                              ariaLabel={t('settings.previewQuality')}
                              size="lg"
                              fit="content"
                              value={previewProxyMode}
                              options={[
                                {
                                  value: 'proxy' as const,
                                  label: t('settings.previewQuality.proxy'),
                                },
                                {
                                  value: 'original' as const,
                                  label: t('settings.previewQuality.original'),
                                },
                              ]}
                              onChange={onPreviewProxyModeChange}
                            />
                          </div>
                        ) : null}
                        {previewStorageApi ? (
                          <PreviewStorageSettings api={previewStorageApi} />
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {uploadsApi ? <UploadsSettings api={uploadsApi} /> : null}
                </section>
              ) : null}

              {displayedSection === 'maintenance' ? (
                <section
                  key="maintenance"
                  className="kator-settings__section"
                  aria-labelledby="kator-settings-maintenance"
                >
                  <h3 id="kator-settings-maintenance" className="kator-settings__section-title">
                    {t('settings.section.maintenance')}
                  </h3>
                  {diagnosticsApi ? <DiagnosticsSettings api={diagnosticsApi} /> : null}
                </section>
              ) : null}

              {displayedSection === 'edit-mode' && agentSettings?.onEditModeChange && (
                <section className="kator-settings__section" aria-labelledby="kator-edit-mode">
                  <div className="kator-settings__group">
                    <h3 id="kator-edit-mode" className="kator-settings__section-title">
                      {t('agent.editMode')}
                    </h3>
                    <p className="kator-settings__hint">{t('agent.modeScope')}</p>
                  </div>
                  <EditModePicker
                    mode={agentSettings.editMode ?? 'propose'}
                    onChange={agentSettings.onEditModeChange}
                    disabled={agentLocked}
                  />
                  {agentSettings.busyReason && (
                    <p className="kator-settings__hint">{agentSettings.busyReason}</p>
                  )}
                </section>
              )}
              {displayedSection === 'agents' && agentSettings ? (
                <section
                  className="kator-settings__section"
                  aria-labelledby="kator-settings-agents"
                >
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
                      {provider &&
                        agentSettings.onProviderChange &&
                        agentSettings.onModelChange && (
                          <div className="kator-settings__group">
                            <h4 className="kator-settings__group-title">
                              {t('settings.providers.defaults')}
                            </h4>
                            <div className="kator-settings__card">
                              <div className="kator-settings__row">
                                <span className="kator-settings__row-heading">
                                  <span className="kator-provider-row__icon" aria-hidden="true">
                                    <TerminalIcon size={16} />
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
                                      <TranslateIcon size={16} />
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
                                      <TranslateIcon size={16} />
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

              {displayedSection === 'connect' && outsideAgents ? (
                <ConnectAgentSettings state={outsideAgents} />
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
                    <div className="kator-settings__card">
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
                    {onOpenWelcome ? (
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">
                            {t('settings.about.welcomeLabel')}
                          </span>
                          <span className="kator-muted">{t('settings.about.welcomeDesc')}</span>
                        </div>
                        <Button size="sm" variant="secondary" onClick={onOpenWelcome}>
                          {t('settings.about.openBtn')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {desktopUpdate ? <UpdateSettings update={desktopUpdate} /> : null}
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.about.legalGroup')}
                    </h4>
                    <div className="kator-settings__card">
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
                          {t('settings.about.viewPolicyBtn')}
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
                          href="https://github.com/davidsokha/kator/blob/main/THIRD_PARTY_NOTICES.md"
                          target="_blank"
                          rel="noreferrer"
                          size="sm"
                          variant="secondary"
                        >
                          {t('settings.about.viewLicensesBtn')}
                        </LinkButton>
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}

              {displayedSection === 'hardware' && hardwareApi ? (
                <HardwareSettings
                  api={hardwareApi}
                  onSpeedUpVoices={
                    localAiApi
                      ? () => {
                          selectSection('local-ai');
                          setShowModel('voxpocket-cuda');
                        }
                      : undefined
                  }
                />
              ) : null}

              {displayedSection === 'local-ai' && localAiApi ? (
                <LocalModelsSettings api={localAiApi} showModel={showModel} />
              ) : null}
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}
