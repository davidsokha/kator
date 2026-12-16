import { useEffect, useState, type FormEvent } from 'react';
import type { LocalModelPackage, LocalModelsResponse, ProviderKind } from '@kator/contracts';
import { validateLoopbackServerUrl } from '../agent-client.js';
import { useI18n, type LocalePreference } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CheckIcon,
  CpuIcon,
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
import { FileBrowser, type ListFolder } from './FileBrowser.js';

export type SettingsSectionId = 'general' | 'agents' | 'local-ai';

/** Server-backed model management actions surfaced in Settings → Local AI. */
export interface LocalAiApi {
  readonly list: () => Promise<LocalModelsResponse>;
  readonly importPackage: (modelId: string, sourceDir: string) => Promise<LocalModelsResponse>;
  readonly verify: (modelId: string) => Promise<LocalModelsResponse>;
  readonly remove: (modelId: string) => Promise<LocalModelsResponse>;
  readonly listFolder: ListFolder;
}

const SETTINGS_SECTION_DEFS = [
  {
    id: 'general',
    labelKey: 'settings.section.general',
    terms:
      'general appearance theme system light dark language locale khmer english ទូទៅ រូបរាង ផ្ទៃពណ៌ ប្រព័ន្ធ ភ្លឺ ងងឹត ភាសា ខ្មែរ',
  },
  {
    id: 'agents',
    labelKey: 'settings.section.agents',
    terms:
      'agents server connection url project id capability token provider model ភ្នាក់ងារ ម៉ាស៊ីនមេ ថូខឹន គម្រោង ម៉ូដែល',
  },
  {
    id: 'local-ai',
    labelKey: 'settings.section.localAi',
    terms:
      'local ai offline model install verify remove import folder ocr speech voice storage AI ក្នុងម៉ាស៊ីន ម៉ូដែល',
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
  readonly connected: boolean;
  /** Non-null when active turns, pending edits, imports, exports, or recovery block switching. */
  readonly busyReason: string | null;
  readonly onApply: (draft: AgentSettingsDraft) => Promise<void>;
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

  const [draftServerUrl, setDraftServerUrl] = useState(agentSettings?.serverUrl ?? '');
  const [draftProjectId, setDraftProjectId] = useState(agentSettings?.projectId ?? '');
  const [draftToken, setDraftToken] = useState(agentSettings?.token ?? '');
  const [draftProvider, setDraftProvider] = useState<ProviderKind | null>(
    agentSettings?.provider ?? null,
  );
  const [draftModel, setDraftModel] = useState(agentSettings?.model ?? '');
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentApplying, setAgentApplying] = useState(false);

  const [localModels, setLocalModels] = useState<LocalModelsResponse | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);
  const [modelBusy, setModelBusy] = useState<string | null>(null);
  const [importTarget, setImportTarget] = useState<LocalModelPackage | null>(null);
  const [importFolder, setImportFolder] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<LocalModelPackage | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveSection(initialSection);
    setSearch('');
    setModelsError(null);
    setModelsNotice(null);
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
  const sections = SETTINGS_SECTION_DEFS.filter(({ id, labelKey, terms }) => {
    const label = t(labelKey).toLowerCase();
    return (
      (id === 'general' ||
        (id === 'agents' && Boolean(agentSettings)) ||
        (id === 'local-ai' && Boolean(localAiApi))) &&
      words.every((word) => `${id} ${label} ${terms}`.includes(word))
    );
  });

  function selectSection(section: SettingsSectionId) {
    setActiveSection(section);
    setSearch('');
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
      setAgentError(t('settings.agents.enterProjectId'));
      return;
    }
    if (!draftToken.trim()) {
      setAgentError(t('settings.agents.enterToken'));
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
          <aside className="kator-settings__sidebar" aria-label={t('settings.sectionsLabel')}>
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
            <nav className="kator-settings__nav" aria-label={t('settings.preferencesGroup')}>
              <p className="kator-settings__nav-label" aria-hidden="true">
                {t('settings.preferencesGroup')}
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
                    ) : section.id === 'agents' ? (
                      <TerminalIcon size={16} />
                    ) : (
                      <CpuIcon size={16} />
                    )}
                    {t(section.labelKey)}
                  </button>
                ))}
                {sections.length === 0 ? (
                  <p className="kator-settings__hint" role="status">
                    {t('settings.noMatches')}
                  </p>
                ) : null}
              </div>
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
                              {canInstall ? (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  disabled={Boolean(modelBusy)}
                                  onClick={() => {
                                    setImportFolder(null);
                                    setImportTarget(pkg);
                                  }}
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

            {activeSection === 'agents' && agentSettings ? (
              <section className="kator-settings__section" aria-labelledby="kator-settings-agents">
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-agents" className="kator-settings__section-title">
                    {t('settings.section.agents')}
                  </h3>
                  <StatusBadge
                    tone={agentSettings.connected ? 'success' : 'neutral'}
                    label={
                      agentSettings.connected
                        ? t('settings.agents.connected')
                        : t('settings.agents.disconnected')
                    }
                  />
                </div>
                <form className="kator-settings__form" onSubmit={(e) => void handleAgentSubmit(e)}>
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.agents.serverConnection')}
                    </h4>
                    <p className="kator-settings__hint">{t('settings.agents.tokenHint')}</p>
                    <div className="kator-settings__fields">
                      <label className="kator-field">
                        <span className="kator-settings__row-label">
                          {t('settings.agents.serverUrl')}
                        </span>
                        <Input
                          ariaLabel={t('settings.agents.serverUrl')}
                          size="md"
                          value={draftServerUrl}
                          placeholder="http://127.0.0.1:4173"
                          disabled={agentApplying}
                          onValueChange={setDraftServerUrl}
                        />
                      </label>
                      <label className="kator-field">
                        <span className="kator-settings__row-label">
                          {t('settings.agents.projectId')}
                        </span>
                        <Input
                          ariaLabel={t('settings.agents.projectId')}
                          size="md"
                          value={draftProjectId}
                          placeholder="proj-..."
                          disabled={agentApplying}
                          onValueChange={setDraftProjectId}
                        />
                      </label>
                    </div>
                    <label className="kator-field">
                      <span className="kator-settings__row-label">
                        {t('settings.agents.capabilityToken')}
                      </span>
                      <Input
                        ariaLabel={t('settings.agents.capabilityToken')}
                        size="md"
                        type="password"
                        value={draftToken}
                        disabled={agentApplying}
                        onValueChange={setDraftToken}
                      />
                    </label>
                  </div>

                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">
                      {t('settings.agents.providerAndModel')}
                    </h4>
                    {agentSettings.providerOptions.length > 0 && draftProvider ? (
                      <div className="kator-settings__row">
                        <div className="kator-settings__row-copy">
                          <span className="kator-settings__row-label">
                            {t('settings.agents.provider')}
                          </span>
                          <span className="kator-muted">{t('settings.agents.providerHint')}</span>
                        </div>
                        <Select
                          ariaLabel={t('settings.agents.defaultProviderAria')}
                          size="md"
                          value={draftProvider}
                          options={agentSettings.providerOptions}
                          disabled={agentApplying}
                          onChange={(next) => {
                            setDraftProvider(next);
                            if (next === 'mock' && !draftModel.trim()) {
                              setDraftModel('mock-v1');
                            }
                          }}
                        />
                      </div>
                    ) : (
                      <p className="kator-settings__hint">{t('settings.agents.noProviders')}</p>
                    )}
                    <label className="kator-field">
                      <span className="kator-settings__row-label">
                        {t('settings.agents.model')}
                      </span>
                      <Input
                        ariaLabel={t('settings.agents.model')}
                        size="md"
                        value={draftModel}
                        placeholder={t('settings.agents.modelPlaceholder')}
                        disabled={agentApplying}
                        onValueChange={setDraftModel}
                      />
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
                      {t('settings.agents.discardChanges')}
                    </Button>
                    <Button
                      type="submit"
                      size="md"
                      variant="primary"
                      disabled={agentApplying || Boolean(agentSettings.busyReason)}
                      data-agent-confirm="Changes the connected server and agent provider settings for this session"
                    >
                      {agentApplying
                        ? t('settings.agents.connecting')
                        : t('settings.agents.connectApply')}
                    </Button>
                  </div>
                </form>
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
          <FileBrowser
            listFolder={localAiApi.listFolder}
            mode="folder"
            disabled={Boolean(modelBusy)}
            onFolderChange={setImportFolder}
          />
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
