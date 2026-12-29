import { useState } from 'react';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { useI18n } from '../i18n/index.js';
import { FolderOpenIcon } from '../ui/icons.js';
import { Button, InlineError, Notice, Progress, StatusBadge } from '../ui/primitives.js';
import {
  exportErrorText,
  exportFolderFromPath,
  LOUD_PEAK_DB,
  type ExportState,
} from './ExportDialog.js';

/** The export the agent started: its real progress with Cancel, then where the file is. */
export function AgentExportCard({
  state,
  onCancel,
}: {
  readonly state: ExportState;
  readonly onCancel: (() => void) | undefined;
}) {
  const { locale, t } = useI18n();
  const [folderError, setFolderError] = useState<string | null>(null);
  if (state.status === 'idle') return null;
  const pct = Math.round(state.progress * 100);
  const folder = exportFolderFromPath(state.outputPath);
  return (
    <section className="kator-chat-permission" aria-label={t('export.title')}>
      {state.status === 'running' ? (
        <>
          <Progress
            ariaLabel={t('export.progressAria')}
            label={pct >= 100 ? t('export.checkingFile') : t('export.rendering')}
            value={pct}
          />
          <div className="kator-chat-permission__actions">
            <Button
              size="sm"
              variant="secondary"
              disabled={!onCancel}
              data-agent-confirm="Cancels the running export"
              onClick={() => onCancel?.()}
            >
              {t('export.cancelExport')}
            </Button>
          </div>
        </>
      ) : null}
      {state.status === 'failed' ? (
        <InlineError>{exportErrorText(state.error, locale)}</InlineError>
      ) : null}
      {state.status === 'cancelled' ? <Notice tone="info">{t('export.cancelled')}</Notice> : null}
      {state.status === 'completed' ? (
        <div role="status">
          <StatusBadge tone="success" label={t('export.exported')} />
          <p className="kator-chat-permission__summary">{state.outputPath}</p>
          {(state.peakDb ?? 0) >= LOUD_PEAK_DB ? (
            <Notice tone="warning">{t('export.tooLoud', { db: state.peakDb!.toFixed(1) })}</Notice>
          ) : null}
          {folder && isDesktopShell() ? (
            <div className="kator-chat-permission__actions">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setFolderError(null);
                  invokeDesktop('open_folder', { path: folder }).catch((err: unknown) =>
                    setFolderError(err instanceof Error ? err.message : String(err)),
                  );
                }}
              >
                <FolderOpenIcon size={14} />
                {t('export.openFolder')}
              </Button>
            </div>
          ) : null}
          {folderError ? <InlineError>{folderError}</InlineError> : null}
        </div>
      ) : null}
    </section>
  );
}
