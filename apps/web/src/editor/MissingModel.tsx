import { useEffect, useSyncExternalStore } from 'react';
import type { LocalModelId } from '@kator/contracts';
import { useI18n } from '../i18n/index.js';
import { Button, InlineError, Progress } from '../ui/primitives.js';
import { localModelName, localModelsStore, type LocalAiApi } from './local-models-store.js';

interface MissingModelProps {
  /** Every model it needs; the ones that are missing are downloaded together. */
  readonly ids: readonly LocalModelId[];
  /** What cannot be done without them. */
  readonly message: string;
  /** Opens Settings → Local AI, for a model that cannot be downloaded from here. */
  readonly onOpenModels?: (() => void) | undefined;
  readonly onInstalled?: (() => void) | undefined;
}

/** Says that a model is missing where it is needed, and downloads it from there. */
export function MissingModel({
  api,
  ...props
}: MissingModelProps & { readonly api?: LocalAiApi | undefined }) {
  return api ? <Downloadable api={api} {...props} /> : <Unavailable {...props} />;
}

function Unavailable({ message, onOpenModels }: Omit<MissingModelProps, 'ids'>) {
  const { t } = useI18n();
  return (
    <>
      <InlineError>{message}</InlineError>
      {onOpenModels ? (
        <Button size="sm" onClick={onOpenModels}>
          {t('voices.openLocalAi')}
        </Button>
      ) : null}
    </>
  );
}

function Downloadable({
  api,
  ids,
  message,
  onOpenModels,
  onInstalled,
}: MissingModelProps & { readonly api: LocalAiApi }) {
  const { t, formatBytes } = useI18n();
  // The same download as in Settings, so it goes on, and shows in both, when this closes.
  const store = localModelsStore(api);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => void store.load(), [store]);

  const missing = ids.flatMap(
    (id) =>
      state.response?.models.filter(
        (item) => item.package.id === id && item.state !== 'installed',
      ) ?? [],
  );
  // The one under way, or else the first that is still to come.
  const status = missing.find((item) => item.activity) ?? missing[0];
  const id = status?.package.id;
  const installed = state.response !== null && missing.length === 0;
  useEffect(() => {
    if (installed) onInstalled?.();
  }, [installed, onInstalled]);

  if (!status && state.checking) return <InlineError>{message}</InlineError>;
  const activity = status?.activity;
  const starting = missing.some((item) => state.operations.get(item.package.id) === 'download');
  const offered =
    api.downloadModel !== undefined &&
    missing.every(
      (item) =>
        item.state === 'not-installed' &&
        item.package.installable &&
        item.unavailable === undefined &&
        item.downloadable === true,
    );
  if (!status || !id || (!offered && !activity && !starting)) {
    return <Unavailable message={message} onOpenModels={onOpenModels} />;
  }

  const model = localModelName(status.package);
  if (activity || starting) {
    const cancelling = state.cancelling.has(id);
    return (
      <div className="kator-missing-model" role="status">
        <Progress
          ariaLabel={t('settings.localAi.downloadingAria', { model })}
          label={
            activity?.phase === 'downloading'
              ? t('settings.localAi.downloadProgress', {
                  received: formatBytes(activity.receivedBytes),
                  total: formatBytes(activity.totalBytes),
                })
              : t(
                  activity?.phase === 'queued'
                    ? 'settings.localAi.queued'
                    : activity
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
        {activity && activity.phase !== 'verifying' && api.cancelDownload ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('settings.localAi.cancelAria', { model })}
            disabled={cancelling}
            onClick={() => void store.cancel(id)}
          >
            {t(
              cancelling
                ? 'settings.localAi.cancellingDownload'
                : 'settings.localAi.cancelDownload',
            )}
          </Button>
        ) : null}
      </div>
    );
  }

  const result = state.results.get(id);
  const failure =
    result?.kind === 'failed'
      ? result.message || t('settings.localAi.genericError')
      : result?.kind === 'stopped'
        ? t('settings.localAi.result.stopped')
        : status.downloadError;
  const free = state.response?.diskFreeBytes ?? null;
  const needed = missing.reduce((sum, item) => sum + (item.requiredFreeBytes ?? 0), 0);
  const full = free !== null && free < needed;
  const models = missing.map((item) => localModelName(item.package)).join(' + ');
  return (
    <>
      <InlineError>
        {full
          ? t('settings.localAi.notEnoughSpace', { size: formatBytes(needed) })
          : (failure ?? message)}
      </InlineError>
      <Button
        size="sm"
        variant="primary"
        disabled={full}
        title={t('missingModel.from')}
        data-agent-confirm={`Downloads ${models} from Hugging Face and installs it on this computer`}
        onClick={() => {
          for (const { package: pkg } of missing)
            void store.run(pkg.id, 'download', (server) => server.downloadModel!(pkg.id));
        }}
      >
        {t('missingModel.download', {
          model: models,
          size: formatBytes(
            missing.reduce(
              (sum, item) => sum + (item.package.downloadBytes ?? item.package.totalBytes),
              0,
            ),
          ),
        })}
      </Button>
    </>
  );
}
