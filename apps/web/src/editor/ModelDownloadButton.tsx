import { useEffect, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon, CheckIcon, DownloadSimpleIcon } from '../ui/icons.js';
import { Button } from '../ui/primitives.js';
import { localModelName, localModelsStore, type LocalAiApi } from './local-models-store.js';

/** How long the header says that a model was installed. */
const INSTALLED_MS = 8000;

/**
 * The header's view of model downloads: progress of the current one, how many wait, and how the
 * last one ended. It opens Settings → Local AI, which has the details and Cancel.
 */
export function ModelDownloadButton({
  api,
  onOpen,
}: {
  readonly api: LocalAiApi;
  readonly onOpen: () => void;
}) {
  const { t, formatBytes } = useI18n();
  const store = localModelsStore(api);
  const { response, outcome } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  // Finds downloads that were already running, for example after a reload.
  useEffect(() => void store.load(), [store]);
  useEffect(() => {
    if (outcome?.kind !== 'installed') return;
    const timer = window.setTimeout(store.clearOutcome, INSTALLED_MS);
    return () => window.clearTimeout(timer);
  }, [outcome, store]);

  const active = response?.models.filter((item) => item.activity) ?? [];
  const current = active.find((item) => item.activity?.phase !== 'queued') ?? active[0];
  const activity = current?.activity;
  const waiting = Math.max(0, active.length - 1);
  const percent =
    activity?.phase === 'downloading'
      ? Math.min(100, Math.floor((100 * activity.receivedBytes) / Math.max(1, activity.totalBytes)))
      : null;

  const label = activity
    ? percent !== null
      ? t('header.model.downloading', { pct: percent })
      : t(activity.phase === 'queued' ? 'header.model.waiting' : 'header.model.checking')
    : outcome
      ? t(outcome.kind === 'installed' ? 'header.model.installed' : 'header.model.failed')
      : null;
  const Icon = activity
    ? DownloadSimpleIcon
    : outcome?.kind === 'installed'
      ? CheckIcon
      : AlertTriangleIcon;
  const hint = current
    ? [
        localModelName(current.package),
        activity?.phase === 'downloading'
          ? t('settings.localAi.downloadProgress', {
              received: formatBytes(activity.receivedBytes),
              total: formatBytes(activity.totalBytes),
            })
          : '',
        waiting > 0 ? t('header.model.queued', { count: waiting }) : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : outcome?.model;

  return (
    <>
      {label !== null ? (
        <Button
          variant="secondary"
          size="sm"
          className="kator-update-button"
          aria-haspopup="dialog"
          aria-description={hint}
          title={hint}
          onClick={onOpen}
        >
          <Icon size={16} />
          <span className="kator-num">
            {label}
            {activity && waiting > 0 ? ` +${waiting}` : ''}
          </span>
          {percent !== null ? (
            <span className="kator-progress__track kator-update-button__track" aria-hidden="true">
              <span className="kator-progress__fill" style={{ width: `${percent}%` }} />
            </span>
          ) : null}
        </Button>
      ) : null}
      {/* The end of a download is announced; its progress is not. */}
      <span className="kator-sr-only" role="status">
        {outcome
          ? `${outcome.model}: ${t(
              outcome.kind === 'installed' ? 'header.model.installed' : 'header.model.failed',
            )}`
          : ''}
      </span>
    </>
  );
}
