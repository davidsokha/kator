import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type {
  LocalModelId,
  LocalModelPackage,
  LocalModelStatus,
  LocalModelUnavailable,
} from '@kator/contracts';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { formatLocalizedDateTime, useI18n, type MessageKey } from '../i18n/index.js';
import {
  AlertTriangleIcon,
  CaptionsIcon,
  CheckIcon,
  ChevronDownIcon,
  CpuIcon,
  FilmIcon,
  FolderIcon,
  LightningIcon,
  MicrophoneIcon,
  MusicIcon,
  UserSoundIcon,
  UsersIcon,
} from '../ui/icons.js';
import { Button, IconButton, InlineError, Modal, Progress } from '../ui/primitives.js';
import { FileBrowser } from './FileBrowser.js';
import { ProviderCheck, useRowFocus } from './ProviderList.js';
import {
  localModelName,
  localModelsStore,
  type LocalAiApi,
  type LocalModelOperation,
  type LocalModelResult,
  type LocalModelsSnapshot,
  type LocalModelsStore,
} from './local-models-store.js';

interface ModelCopy {
  /** What it is for, in a few words. */
  readonly purpose: MessageKey;
  readonly about: MessageKey;
  readonly icon: ReactNode;
}

const MODEL_COPY: Readonly<Record<LocalModelId, ModelCopy>> = {
  'whisper-large-v3-turbo': {
    purpose: 'settings.localAi.whisper',
    about: 'settings.localAi.whisperAbout',
    icon: <MicrophoneIcon size={16} />,
  },
  'krama-km': {
    purpose: 'settings.localAi.krama',
    about: 'settings.localAi.kramaAbout',
    icon: <MicrophoneIcon size={16} />,
  },
  'cohere-transcribe-2-nano': {
    purpose: 'settings.localAi.cohereNano',
    about: 'settings.localAi.cohereNanoAbout',
    icon: <LightningIcon size={16} />,
  },
  'pp-ocrv6-small': {
    purpose: 'settings.localAi.ocr',
    about: 'settings.localAi.ocrAbout',
    icon: <CaptionsIcon size={16} />,
  },
  'pyannote-campplus': {
    purpose: 'settings.localAi.speakers',
    about: 'settings.localAi.speakersAbout',
    icon: <UsersIcon size={16} />,
  },
  voxcpm2: {
    purpose: 'settings.localAi.voxCpm',
    about: 'settings.localAi.voxCpmAbout',
    icon: <UserSoundIcon size={16} />,
  },
  'voxpocket-v6.3': {
    purpose: 'settings.localAi.voxPocket',
    about: 'settings.localAi.voxPocketAbout',
    icon: <UserSoundIcon size={16} />,
  },
  'voxpocket-cuda': {
    purpose: 'settings.localAi.cuda',
    about: 'settings.localAi.cudaVoiceHint',
    icon: <CpuIcon size={16} />,
  },
  'kokoro-82m': {
    purpose: 'settings.localAi.kokoro',
    about: 'settings.localAi.kokoroAbout',
    icon: <UserSoundIcon size={16} />,
  },
  'kokoro-voices-en': {
    purpose: 'settings.localAi.kokoroVoices',
    about: 'settings.localAi.kokoroVoicesAbout',
    icon: <UserSoundIcon size={16} />,
  },
  'clip-browser': {
    purpose: 'settings.localAi.clips',
    about: 'settings.localAi.clipsAbout',
    icon: <FilmIcon size={16} />,
  },
  htdemucs: {
    purpose: 'settings.localAi.separation',
    about: 'settings.localAi.separationAbout',
    icon: <MusicIcon size={16} />,
  },
};

/** Grouped by what they are for. Rows keep their place when a model is installed or removed. */
const GROUPS: readonly { readonly title: MessageKey; readonly ids: readonly LocalModelId[] }[] = [
  {
    title: 'settings.localAi.group.transcripts',
    ids: [
      'whisper-large-v3-turbo',
      'krama-km',
      'cohere-transcribe-2-nano',
      'pp-ocrv6-small',
      'pyannote-campplus',
    ],
  },
  {
    title: 'settings.localAi.group.voices',
    ids: [
      'voxcpm2',
      'voxpocket-v6.3',
      'voxpocket-cuda',
      'kokoro-82m',
      'kokoro-voices-en',
      'htdemucs',
    ],
  },
  {
    title: 'settings.localAi.group.clips',
    ids: ['clip-browser'],
  },
];

const DEFAULT_HOST = 'Hugging Face';

/** Who serves each download, named before it starts. */
function downloadHosts(id: LocalModelId): string {
  if (id === 'krama-km') return 'Hugging Face, GitHub';
  if (id === 'voxpocket-cuda') return 'Hugging Face, NVIDIA';
  if (id === 'clip-browser') return 'Google';
  return DEFAULT_HOST;
}

/** Why a package that Kator offers elsewhere cannot be installed on this computer. */
const UNAVAILABLE_KEYS: Record<LocalModelUnavailable, MessageKey> = {
  windows: 'settings.localAi.needs.windows',
  runtime: 'settings.localAi.needs.runtime',
  gpu: 'settings.localAi.needs.gpu',
  included: 'settings.localAi.cuda',
  'windows-app': 'settings.localAi.needs.windowsApp',
};

const RESULT_KEYS: Record<Exclude<LocalModelResult['kind'], 'failed'>, MessageKey> = {
  installed: 'settings.localAi.result.installed',
  verified: 'settings.localAi.result.verified',
  removed: 'settings.localAi.result.removed',
  cancelled: 'settings.localAi.result.cancelled',
  stopped: 'settings.localAi.result.stopped',
};

function useStore(store: LocalModelsStore): LocalModelsSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Reads the models again when Settings opens; the header has read them once before. */
export function useLocalModelsPreload(api: LocalAiApi | undefined, open: boolean) {
  useEffect(() => {
    if (open && api) void localModelsStore(api).load();
  }, [api, open]);
}

/** Settings → Local AI: what each model does, and downloading, checking and removing it. */
export function LocalModelsSettings({
  api,
  showModel = null,
}: {
  readonly api: LocalAiApi;
  /** The model another page sent the person to: its row is opened, scrolled to and focused. */
  readonly showModel?: LocalModelId | null;
}) {
  const { t, formatBytes } = useI18n();
  const store = localModelsStore(api);
  const state = useStore(store);
  const { response } = state;
  useEffect(() => store.clearNotices, [store]);
  // This page shows how downloads end, so the header need not.
  useEffect(() => {
    if (state.outcome !== null) store.clearOutcome();
  }, [state.outcome, store]);

  const models = response?.models ?? [];
  const known = new Set<string>(GROUPS.flatMap((group) => group.ids));
  const groups = [
    ...GROUPS.map(({ title, ids }) => ({
      title,
      rows: ids.flatMap((id) => models.find((item) => item.package.id === id) ?? []),
      // Krama can also run from a source checkout, which has no package to manage.
      krama:
        ids.includes('krama-km') &&
        response !== null &&
        state.kramaReady !== undefined &&
        !models.some((item) => item.package.id === 'krama-km'),
    })),
    {
      title: 'settings.localAi.group.other' as const,
      rows: models.filter((item) => !known.has(item.package.id)),
      krama: false,
    },
  ].filter((group) => group.rows.length > 0 || group.krama);
  const usedBytes = models.reduce((sum, item) => sum + (item.installedBytes ?? 0), 0);

  return (
    <section className="kator-settings__section" aria-labelledby="kator-settings-local-ai">
      <div className="kator-settings__section-header">
        <h3 id="kator-settings-local-ai" className="kator-settings__section-title">
          {t('settings.section.localAi')}
        </h3>
        <ProviderCheck
          state={{
            checking: state.checking,
            checkedAt: state.checkedAt,
            checkAgain: () => void store.load(),
            error: state.loadError === null ? null : { provider: null },
          }}
        />
      </div>
      <p className="kator-settings__hint">{t('settings.localAi.offlineHint')}</p>
      {state.loadError !== null ? (
        <InlineError>{state.loadError || t('settings.localAi.genericError')}</InlineError>
      ) : null}
      {groups.map((group) => (
        <div className="kator-settings__group" key={group.title}>
          <h4 className="kator-settings__group-title">{t(group.title)}</h4>
          <ul className="kator-provider-list" aria-label={t(group.title)}>
            {group.krama ? <KramaRow ready={state.kramaReady === true} /> : null}
            {group.rows.map((status) => (
              <ModelRow
                key={status.package.id}
                api={api}
                store={store}
                state={state}
                status={status}
                initiallyShown={status.package.id === showModel}
              />
            ))}
          </ul>
        </div>
      ))}
      {response ? (
        <div className="kator-settings__group">
          <h4 className="kator-settings__group-title">{t('settings.localAi.group.storage')}</h4>
          <div className="kator-provider-item">
            <div className="kator-provider-row">
              <span className="kator-provider-row__icon" aria-hidden="true">
                <FolderIcon size={16} />
              </span>
              <div className="kator-provider-row__copy">
                <span className="kator-settings__row-label">
                  {t('settings.localAi.storageLabel')}
                </span>
                <span className="kator-provider-row__summary">
                  <bdi>{response.storageDir}</bdi>
                </span>
              </div>
              <span className="kator-local-row__state kator-num">
                {t('settings.localAi.used', { size: formatBytes(usedBytes) })}
                {response.diskFreeBytes !== null
                  ? ` · ${t('settings.localAi.free', { size: formatBytes(response.diskFreeBytes) })}`
                  : ''}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function KramaRow({ ready }: { readonly ready: boolean }) {
  const { t } = useI18n();
  return (
    <li className="kator-provider-item" data-model-id="krama-preview">
      <div className="kator-provider-row">
        <span className="kator-provider-row__icon" aria-hidden="true">
          {MODEL_COPY['krama-km'].icon}
        </span>
        <div className="kator-provider-row__copy">
          <span className="kator-settings__row-label">Krama</span>
          <span className="kator-provider-row__summary">
            {t(ready ? 'settings.localAi.krama' : 'transcript.krama.missing')}
          </span>
        </div>
        <span className="kator-local-row__state">
          {ready ? <CheckIcon size={16} /> : null}
          {t(ready ? 'settings.localAi.kramaReady' : 'settings.localAi.status.unavailable')}
        </span>
      </div>
    </li>
  );
}

function ModelRow({
  api,
  store,
  state,
  status,
  initiallyShown,
}: {
  readonly api: LocalAiApi;
  readonly store: LocalModelsStore;
  readonly state: LocalModelsSnapshot;
  readonly status: LocalModelStatus;
  readonly initiallyShown: boolean;
}) {
  const { t, locale, formatBytes } = useI18n();
  const [open, setOpen] = useState(initiallyShown);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const desktop = isDesktopShell();

  const pkg: LocalModelPackage = status.package;
  const { id } = pkg;
  const model = localModelName(pkg);
  const copy = MODEL_COPY[id] as ModelCopy | undefined;
  const operation = state.operations.get(id) ?? null;
  const activity = status.activity ?? null;
  const downloading = operation === 'download' || activity !== null;
  const busy = operation !== null || activity !== null;
  const cancelling = state.cancelling.has(id);
  const result: LocalModelResult | null =
    state.results.get(id) ??
    (status.downloadError !== undefined && !busy
      ? { kind: 'failed', message: status.downloadError }
      : null);

  const installed = status.state === 'installed';
  const removable = installed || (status.state === 'invalid' && status.owned);
  const unavailable = status.state === 'not-installed' ? status.unavailable : undefined;
  const canInstall =
    status.state === 'not-installed' && pkg.installable && unavailable === undefined;
  const canDownload = canInstall && status.downloadable === true && api.downloadModel !== undefined;
  const size = formatBytes(pkg.downloadBytes ?? pkg.totalBytes);
  const free = state.response?.diskFreeBytes ?? null;
  const missingSpace =
    canDownload && status.requiredFreeBytes !== undefined && free !== null
      ? free < status.requiredFreeBytes
      : false;
  const kramaMissing = id === 'krama-km' && installed && state.kramaReady === false;
  const warning = status.problem ?? (kramaMissing ? t('transcript.krama.missing') : null);
  const experimental = pkg.acceptance === 'pending' || pkg.distribution !== 'cleared';
  const alert =
    warning ??
    (missingSpace && status.requiredFreeBytes !== undefined
      ? t('settings.localAi.notEnoughSpace', { size: formatBytes(status.requiredFreeBytes) })
      : null);
  const hosts = downloadHosts(id);
  const purpose = copy ? t(copy.purpose) : pkg.capability;
  const summary =
    alert ??
    (unavailable !== undefined ? t(UNAVAILABLE_KEYS[unavailable]) : null) ??
    (pkg.distribution === 'unresolved' && !installed
      ? t('settings.localAi.unresolvedRights')
      : // The page says that downloads come from Hugging Face; a row names any other source.
        canDownload && hosts !== DEFAULT_HOST
        ? `${purpose} · ${hosts}`
        : purpose);

  const detailsId = `kator-local-model-${id}`;
  const panel = confirmRemove && removable && !busy ? 'remove' : open ? 'details' : null;
  const rowRef = useRef<HTMLLIElement>(null);
  useRowFocus(
    rowRef,
    [status.state, operation, activity?.phase, panel, result?.kind, importing].join(),
  );

  const showRef = useRef(initiallyShown);
  useEffect(() => {
    if (!showRef.current) return;
    showRef.current = false;
    rowRef.current?.scrollIntoView?.({ block: 'center' });
    rowRef.current?.focus({ preventScroll: true });
  }, []);

  const close = () => {
    setOpen(false);
    setPickError(null);
  };
  const run = (kind: LocalModelOperation, action: Parameters<LocalModelsStore['run']>[2]) => {
    close();
    setConfirmRemove(false);
    void store.run(id, kind, action);
  };

  async function chooseFolder() {
    setPickError(null);
    if (!desktop) {
      setFolder(null);
      setImporting(true);
      return;
    }
    setPicking(true);
    try {
      const chosen = await invokeDesktop<string | null>('pick_project_folder', {
        title: t('native.pickModelFolderTitle'),
      });
      if (!chosen) return;
      setFolder(chosen);
      setImporting(true);
    } catch (err) {
      setPickError(err instanceof Error ? err.message : t('settings.localAi.genericError'));
    } finally {
      setPicking(false);
    }
  }

  const facts: readonly (readonly [MessageKey, string])[] = [
    [
      'settings.localAi.fact.model',
      experimental ? `${pkg.model} · ${t('settings.localAi.status.experimental')}` : pkg.model,
    ],
    ['settings.localAi.fact.license', [pkg.license, pkg.licenseNote].filter(Boolean).join(' · ')],
    ['settings.localAi.fact.runtime', pkg.runtime],
    ...(canDownload
      ? [
          ['settings.localAi.fact.source', hosts] as const,
          ...(status.requiredFreeBytes !== undefined
            ? [['settings.localAi.fact.space', formatBytes(status.requiredFreeBytes)] as const]
            : []),
        ]
      : [['settings.localAi.fact.size', formatBytes(pkg.totalBytes)] as const]),
    ...(canInstall && !canDownload
      ? [
          [
            'settings.localAi.fact.files',
            pkg.artifacts.map((item) => item.relativePath).join(', '),
          ] as const,
        ]
      : []),
    ...(status.installedAt
      ? [
          [
            'settings.localAi.fact.checked',
            formatLocalizedDateTime(locale, Date.parse(status.installedAt), {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
          ] as const,
        ]
      : []),
    ...(warning !== null ? [['settings.localAi.fact.folder', status.directory] as const] : []),
  ];

  return (
    <li
      ref={rowRef}
      tabIndex={-1}
      className="kator-provider-item"
      data-model-id={id}
      data-state={status.state}
    >
      <div className="kator-provider-row">
        <span className="kator-provider-row__icon" aria-hidden="true">
          {copy?.icon ?? <CpuIcon size={16} />}
        </span>
        <div className="kator-provider-row__copy">
          <span className="kator-settings__row-label">{model}</span>
          <span
            className={
              alert !== null
                ? 'kator-provider-row__summary kator-local-row__warning'
                : 'kator-provider-row__summary'
            }
          >
            {alert !== null ? <AlertTriangleIcon size={16} /> : null}
            {summary}
          </span>
        </div>

        {downloading ? (
          activity?.phase !== 'verifying' && api.cancelDownload ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('settings.localAi.cancelAria', { model })}
              aria-disabled={cancelling || undefined}
              onClick={() => void store.cancel(id)}
            >
              {t(
                cancelling
                  ? 'settings.localAi.cancellingDownload'
                  : 'settings.localAi.cancelDownload',
              )}
            </Button>
          ) : null
        ) : canInstall ? (
          <>
            <span className="kator-local-row__state kator-num">{size}</span>
            {busy ? null : canDownload ? (
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('settings.localAi.downloadAria', { model })}
                disabled={missingSpace}
                data-agent-confirm={`Downloads ${model} from ${hosts} and installs it on this computer`}
                onClick={() => run('download', (server) => server.downloadModel!(id))}
              >
                {t('settings.localAi.download')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                aria-label={t('settings.localAi.installAria', { model })}
                disabled={picking}
                onClick={() => void chooseFolder()}
              >
                {t('settings.localAi.installFromFolderBtn')}
              </Button>
            )}
          </>
        ) : (
          <>
            {installed || unavailable === 'included' ? (
              <span className="kator-local-row__state">
                <CheckIcon size={16} />
                {t(
                  installed
                    ? 'settings.localAi.status.installed'
                    : 'settings.localAi.status.included',
                )}
              </span>
            ) : status.state === 'not-installed' ? (
              <span className="kator-local-row__state">
                {t('settings.localAi.status.unavailable')}
              </span>
            ) : null}
          </>
        )}
        <IconButton
          size="sm"
          aria-label={t('settings.localAi.details', { model })}
          title={t('settings.localAi.details', { model })}
          aria-expanded={panel !== null}
          aria-controls={panel !== null ? detailsId : undefined}
          onClick={() => {
            setOpen(panel === null);
            setConfirmRemove(false);
          }}
        >
          <ChevronDownIcon
            size={16}
            className={panel !== null ? 'kator-provider-row__chevron--open' : undefined}
          />
        </IconButton>
      </div>

      {activity?.phase === 'queued' ? (
        <div className="kator-provider-panel">
          <p className="kator-provider-panel__text" role="status">
            {t('settings.localAi.queued')}
          </p>
        </div>
      ) : downloading ? (
        <div className="kator-provider-panel">
          <Progress
            ariaLabel={t('settings.localAi.downloadingAria', { model })}
            label={
              activity?.phase === 'downloading'
                ? t('settings.localAi.downloadProgress', {
                    received: formatBytes(activity.receivedBytes),
                    total: formatBytes(activity.totalBytes),
                  })
                : t(
                    activity
                      ? 'settings.localAi.verifyingDownload'
                      : 'settings.localAi.startingDownload',
                  )
            }
            value={
              activity?.phase === 'downloading'
                ? (100 * activity.receivedBytes) / Math.max(1, activity.totalBytes)
                : null
            }
          />
        </div>
      ) : operation !== null ? (
        <div className="kator-provider-panel">
          <p className="kator-provider-panel__text" role="status">
            {t(
              operation === 'verify'
                ? 'settings.localAi.verifyingFiles'
                : operation === 'remove'
                  ? 'settings.localAi.removingFiles'
                  : 'settings.localAi.installingFiles',
            )}
          </p>
        </div>
      ) : null}

      {result?.kind === 'failed' || result?.kind === 'stopped' || pickError !== null ? (
        <div className="kator-provider-panel">
          <InlineError>
            {result?.kind === 'stopped'
              ? t(RESULT_KEYS.stopped)
              : (pickError ??
                ((result?.kind === 'failed' && result.message) ||
                  t('settings.localAi.genericError')))}
          </InlineError>
        </div>
      ) : result && !busy ? (
        <div className="kator-provider-panel">
          <p className="kator-provider-panel__text" role="status">
            {t(RESULT_KEYS[result.kind])}
          </p>
        </div>
      ) : null}

      {panel !== null ? (
        <div className="kator-provider-panel" id={detailsId}>
          {panel === 'remove' ? (
            <>
              <p className="kator-provider-panel__text">
                {t('settings.localAi.removeConfirm', { model, size: formatBytes(pkg.totalBytes) })}
              </p>
              <div className="kator-provider-panel__actions">
                <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
                  {t('settings.account.cancel')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  data-agent-confirm="Removes the installed local model files from this computer"
                  onClick={() => run('remove', (server) => server.remove(id))}
                >
                  {t('settings.localAi.remove')}
                </Button>
              </div>
            </>
          ) : (
            <>
              {canInstall && !canDownload ? (
                <p className="kator-provider-panel__text">{t('settings.localAi.folderOnly')}</p>
              ) : null}
              {copy ? <p className="kator-provider-panel__text">{t(copy.about)}</p> : null}
              <dl className="kator-local-facts">
                {facts.map(([label, value]) => (
                  <div key={label}>
                    <dt>{t(label)}</dt>
                    <dd>
                      <bdi>{value}</bdi>
                    </dd>
                  </div>
                ))}
              </dl>
              {(canInstall || removable) && !busy ? (
                <div className="kator-provider-panel__actions">
                  {canDownload ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={picking}
                      onClick={() => void chooseFolder()}
                    >
                      {t('settings.localAi.installFromFolderBtn')}
                    </Button>
                  ) : null}
                  {installed ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => run('verify', (server) => server.verify(id))}
                    >
                      {t('settings.localAi.verifyBtn')}
                    </Button>
                  ) : null}
                  {removable ? (
                    <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(true)}>
                      {t('settings.localAi.removeBtn')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {importing
        ? createPortal(
            <Modal
              open
              onClose={() => setImporting(false)}
              title={t('settings.localAi.installModalTitle', { model })}
              description={t('settings.localAi.installModalDesc')}
              size="lg"
              className="kator-browser-dialog kator-import-dialog"
              footer={
                <>
                  <span className="kator-modal__spacer kator-settings__hint" role="status">
                    {folder ? t('settings.localAi.folderStatus', { folder }) : ''}
                  </span>
                  {desktop ? (
                    <Button
                      variant="secondary"
                      disabled={picking}
                      onClick={() => void chooseFolder()}
                    >
                      {t('settings.localAi.chooseAnotherFolderBtn')}
                    </Button>
                  ) : null}
                  <Button variant="ghost" onClick={() => setImporting(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!folder}
                    data-agent-confirm="Installs this verified model package into Kator's local model folder"
                    onClick={() => {
                      if (!folder) return;
                      setImporting(false);
                      run('import', (server) => server.importPackage(id, folder));
                    }}
                  >
                    {t('settings.localAi.installAndVerifyBtn')}
                  </Button>
                </>
              }
            >
              {desktop ? (
                <p className="kator-settings__hint">{t('settings.localAi.nativeFolderHint')}</p>
              ) : (
                <FileBrowser listFolder={api.listFolder} mode="folder" onFolderChange={setFolder} />
              )}
            </Modal>,
            document.body,
          )
        : null}
    </li>
  );
}
