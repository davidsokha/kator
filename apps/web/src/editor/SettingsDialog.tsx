import { useEffect, useState, type FormEvent } from 'react';
import type { LocalModelPackage, LocalModelsResponse, ProviderKind } from '@kator/contracts';
import { validateLoopbackServerUrl } from '../agent-client.js';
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
import { FileBrowser, formatBytes, type ListFolder } from './FileBrowser.js';

export type SettingsSectionId = 'general' | 'agents' | 'local-ai';

/** Server-backed model management actions surfaced in Settings → Local AI. */
export interface LocalAiApi {
  readonly list: () => Promise<LocalModelsResponse>;
  readonly importPackage: (modelId: string, sourceDir: string) => Promise<LocalModelsResponse>;
  readonly verify: (modelId: string) => Promise<LocalModelsResponse>;
  readonly remove: (modelId: string) => Promise<LocalModelsResponse>;
  readonly listFolder: ListFolder;
}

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
  {
    id: 'local-ai',
    label: 'Local AI',
    terms: 'local ai offline model install verify remove import folder ocr speech voice storage',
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
  readonly agentSettings?: AgentSettingsConfig | undefined;
  readonly localAiApi?: LocalAiApi | undefined;
}

function modelSizeLabel(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${mib.toFixed(2)} MiB`;
}

function modelErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.replace(/^[A-Z_]+:\s*/, '');
  }
  return 'That did not work. Try again.';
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
  localAiApi,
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
      setModelsError(modelErrorMessage(err));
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
      setModelsError(modelErrorMessage(err));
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
      `${target.model} installed and verified.`,
    );
  }

  async function confirmRemove() {
    if (!removeTarget || !localAiApi || modelBusy) return;
    const target = removeTarget;
    setRemoveTarget(null);
    await runModelAction(
      target.id,
      () => localAiApi.remove(target.id),
      `${target.model} removed from this computer.`,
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

  const words = search.trim().toLowerCase().split(/\s+/);
  const sections = SETTINGS_SECTIONS.filter(
    ({ id, terms }) =>
      (id === 'general' ||
        (id === 'agents' && Boolean(agentSettings)) ||
        (id === 'local-ai' && Boolean(localAiApi))) &&
      words.every((word) => `${id} ${terms}`.includes(word)),
  );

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
    <>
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
                    ) : section.id === 'agents' ? (
                      <TerminalIcon size={16} />
                    ) : (
                      <CpuIcon size={16} />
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

            {activeSection === 'local-ai' && localAiApi ? (
              <section
                className="kator-settings__section"
                aria-labelledby="kator-settings-local-ai"
              >
                <div className="kator-settings__section-header">
                  <h3 id="kator-settings-local-ai" className="kator-settings__section-title">
                    Local AI
                  </h3>
                  {modelsLoading ? (
                    <span className="kator-settings__hint" role="status">
                      Reading installed models.
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={Boolean(modelBusy)}
                      onClick={() => void loadLocalModels()}
                    >
                      Refresh
                    </Button>
                  )}
                </div>
                <p className="kator-settings__hint">
                  Models stay on this computer and are used offline. Kator installs a copy only from
                  a package whose files match the verified sizes and SHA-256 hashes.
                </p>
                {modelsError ? <InlineError>{modelsError}</InlineError> : null}
                {modelsNotice ? <Notice tone="info">{modelsNotice}</Notice> : null}
                {localModels ? (
                  <div className="kator-settings__group">
                    <h4 className="kator-settings__group-title">Models</h4>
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
                                  Not available for installation while distribution rights are
                                  unresolved.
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
                                    ? 'Verifying installed files.'
                                    : 'Installing and verifying.'}
                                </span>
                              ) : null}
                            </div>
                            <div className="kator-local-model__actions">
                              {installed ? (
                                <StatusBadge
                                  tone="success"
                                  icon={<CheckIcon size={12} />}
                                  label="Installed"
                                />
                              ) : null}
                              {invalid ? (
                                <StatusBadge
                                  tone="warning"
                                  icon={<AlertTriangleIcon size={12} />}
                                  label="Needs attention"
                                />
                              ) : null}
                              {unmanaged ? (
                                <StatusBadge
                                  tone="warning"
                                  icon={<AlertTriangleIcon size={12} />}
                                  label="Unmanaged folder"
                                />
                              ) : null}
                              {experimental ? (
                                <StatusBadge tone="warning" label="Experimental" />
                              ) : null}
                              {!installed && !invalid && !unmanaged && !pkg.installable ? (
                                <StatusBadge tone="neutral" label="Unavailable" />
                              ) : null}
                              {!installed &&
                              !invalid &&
                              !unmanaged &&
                              pkg.installable &&
                              !experimental ? (
                                <StatusBadge tone="neutral" label="Not installed" />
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
                                        `${pkg.model} verified.`,
                                      )
                                    }
                                  >
                                    Verify
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={Boolean(modelBusy)}
                                    onClick={() => setRemoveTarget(pkg)}
                                  >
                                    Remove…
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
                                  Remove files…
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
                                  Install from folder…
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <p className="kator-settings__hint kator-local-models__storage">
                      Model folder: <bdi>{localModels.storageDir}</bdi>
                      {localModels.diskFreeBytes !== null
                        ? ` · ${formatBytes(localModels.diskFreeBytes)} free`
                        : ''}
                    </p>
                  </div>
                ) : !modelsLoading && !modelsError ? (
                  <Button size="sm" variant="secondary" onClick={() => void loadLocalModels()}>
                    Load models
                  </Button>
                ) : null}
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
                      Tokens are kept in memory for this session only and are never written to
                      browser storage.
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
                            Configured by the connected local server. Changing provider resets
                            consent.
                          </span>
                        </div>
                        <Select
                          ariaLabel="Default agent provider"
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
                      data-agent-confirm="Changes the connected server and agent provider settings for this session"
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

      {importTarget && localAiApi ? (
        <Modal
          open
          onClose={() => {
            if (!modelBusy) {
              setImportTarget(null);
              setImportFolder(null);
            }
          }}
          title={`Install ${importTarget.model}`}
          description="Choose the folder containing the downloaded model files. Kator verifies every file's size and SHA-256 hash before installing a copy."
          size="lg"
          className="kator-browser-dialog kator-import-dialog"
          footer={
            <>
              <span className="kator-modal__spacer kator-settings__hint" role="status">
                {modelBusy
                  ? 'Installing and verifying.'
                  : importFolder
                    ? `Folder: ${importFolder}`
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
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={Boolean(modelBusy) || !importFolder}
                data-agent-confirm="Installs this verified model package into Kator's local model folder"
                onClick={() => void confirmImport()}
              >
                Install and verify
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
          title={`Remove ${removeTarget.model}?`}
          description="Its local model files will be removed from this computer. Project media, originals and revisions are not touched."
          size="sm"
          footer={
            <>
              <Button
                variant="ghost"
                disabled={Boolean(modelBusy)}
                onClick={() => setRemoveTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={Boolean(modelBusy)}
                data-agent-confirm="Removes the installed local model files from this computer"
                onClick={() => void confirmRemove()}
              >
                Remove model
              </Button>
            </>
          }
        >
          <p className="kator-settings__hint">
            You can install it again from a verified package. Models with unresolved rights stay
            unavailable until their review is cleared.
          </p>
        </Modal>
      ) : null}
    </>
  );
}
