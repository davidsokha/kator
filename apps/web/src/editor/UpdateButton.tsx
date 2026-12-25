import type { UpdateStatus } from '../desktop-update.js';
import { useI18n } from '../i18n/index.js';
import { AlertTriangleIcon, DownloadSimpleIcon, RefreshIcon } from '../ui/icons.js';
import { Button } from '../ui/primitives.js';

export interface UpdateButtonProps {
  readonly status: UpdateStatus;
  readonly onDownload: () => void;
  /** Resolves to false when Kator could not restart. */
  readonly onInstall: () => Promise<boolean>;
  /** Opens Settings → About, which explains problems and can cancel a download. */
  readonly onOpenDetails: () => void;
}

/**
 * The header's one-button update: download, progress, then restart. It stays the same element in
 * every phase so keyboard focus survives, and ignores clicks while downloading so that a click
 * meant for the progress cannot restart Kator.
 */
export function UpdateButton({ status, onDownload, onInstall, onOpenDetails }: UpdateButtonProps) {
  const { t, formatBytes } = useI18n();
  const { phase, error } = status;
  if (!status.supported || !['available', 'downloading', 'ready', 'installing'].includes(phase)) {
    return null;
  }
  const version = status.version ?? '';
  const size = formatBytes(status.totalBytes);
  const failed = phase === 'available' && error !== null;
  const busy = phase === 'downloading' || phase === 'installing';
  const percent =
    status.totalBytes > 0
      ? Math.min(100, Math.floor((status.receivedBytes / status.totalBytes) * 100))
      : 0;

  const label = failed
    ? t('settings.update.headerFailed')
    : phase === 'available'
      ? t('settings.update.headerDownload')
      : phase === 'downloading'
        ? t('settings.update.headerDownloading', { pct: percent })
        : phase === 'ready'
          ? t('settings.update.restart')
          : t('settings.update.installing');
  const Icon = failed
    ? AlertTriangleIcon
    : phase === 'available' || phase === 'downloading'
      ? DownloadSimpleIcon
      : RefreshIcon;
  const hint = failed
    ? undefined
    : phase === 'available'
      ? `${t('settings.update.available', { version })}. ${t('settings.update.availableHint', { size })}`
      : phase === 'downloading'
        ? t('settings.update.progressBytes', {
            received: formatBytes(status.receivedBytes),
            total: size,
          })
        : phase === 'ready'
          ? [
              t('settings.update.readyHint'),
              status.replacesVoiceRuntime ? t('settings.update.voiceRuntime') : '',
            ]
              .filter(Boolean)
              .join(' ')
          : undefined;
  const confirm = failed
    ? undefined
    : phase === 'available'
      ? `Downloads Kator ${version} (${size})`
      : phase === 'ready'
        ? `Closes Kator, installs ${version} and restarts`
        : undefined;

  const handleClick = () => {
    if (busy) return;
    if (failed) onOpenDetails();
    else if (phase === 'available') onDownload();
    else {
      void onInstall().then((restarting) => {
        if (!restarting) onOpenDetails();
      });
    }
  };

  return (
    <>
      <Button
        variant={phase === 'ready' ? 'export' : 'secondary'}
        size="sm"
        className="kator-update-button"
        data-phase={phase}
        aria-disabled={busy || undefined}
        aria-haspopup={failed ? 'dialog' : undefined}
        aria-description={hint}
        title={hint}
        data-agent-confirm={confirm}
        onClick={handleClick}
      >
        <Icon size={16} />
        <span className="kator-num">{label}</span>
        {phase === 'downloading' ? (
          <span className="kator-progress__track kator-update-button__track" aria-hidden="true">
            <span className="kator-progress__fill" style={{ width: `${percent}%` }} />
          </span>
        ) : null}
      </Button>
      <span className="kator-sr-only" role="status">
        {phase === 'ready' ? t('settings.update.ready', { version }) : ''}
      </span>
    </>
  );
}
