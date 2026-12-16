import { useId, useState } from 'react';
import { secondsToRationalTime } from '@kator/core';
import type { ExportRange } from '../agent-client.js';
import { translate, type SupportedLocale, useI18n } from '../i18n/index.js';
import { DownloadIcon } from '../ui/icons.js';
import {
  Button,
  InlineError,
  Input,
  LinkButton,
  Modal,
  Notice,
  Progress,
  Segmented,
  StatusBadge,
} from '../ui/primitives.js';
import { formatClock, parseClock } from './clock.js';
import { formatTimecode, stageOf, type WorkspaceProjectView } from './workspace-store.js';

export interface ExportState {
  readonly status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  readonly progress: number;
  readonly outputPath?: string | undefined;
  readonly error?: string | undefined;
  /** Signed URL of the finished file. */
  readonly fileUrl?: string | undefined;
}

export interface ExportOptions {
  readonly outputFilename?: string | undefined;
  readonly range?: ExportRange | undefined;
}

export interface ExportDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly project: WorkspaceProjectView;
  readonly durationSeconds: number;
  readonly playheadSeconds: number;
  readonly exportState: ExportState | undefined;
  readonly onExport: ((options: ExportOptions) => void) | undefined;
  readonly onCancelExport: (() => void) | undefined;
}

/** File names the server accepts: one plain name, with `.mp4` added. */
export function exportFilename(raw: string): string | null {
  const name = raw
    .trim()
    .replace(/\.mp4$/i, '')
    .replace(/[^\p{L}\p{M}\p{N}._ -]+/gu, '-')
    .replace(/^[.\s-]+|[.\s]+$/g, '');
  return name ? `${name.slice(0, 100)}.mp4` : null;
}

/** A server error code as a sentence that says what to do; the code stays for a bug report. */
export function exportErrorText(error: string | undefined, locale: SupportedLocale = 'en'): string {
  const code = error ?? '';
  if (!code) return translate(locale, 'export.error.default');
  const known = [
    ['INSUFFICIENT_DISK_SPACE', 'export.error.INSUFFICIENT_DISK_SPACE'],
    ['EXPORT_FILE_EXISTS', 'export.error.EXPORT_FILE_EXISTS'],
    ['EXPORT_ALREADY_RUNNING', 'export.error.EXPORT_ALREADY_RUNNING'],
    ['STALE_REVISION', 'export.error.STALE_REVISION'],
    ['ORIGINAL_MEDIA_', 'export.error.ORIGINAL_MEDIA_'],
    ['EXPORT_OUTPUT_', 'export.error.EXPORT_OUTPUT_'],
  ] as const;
  const match = known.find(([part]) => code.includes(part));
  return match
    ? `${translate(locale, match[1])} (${/[A-Z][A-Z_]{5,}/.exec(code)?.[0] ?? match[0]})`
    : translate(locale, 'export.error.withDetail', { detail: code });
}

export function ExportDialog({
  open,
  onClose,
  project,
  durationSeconds,
  playheadSeconds,
  exportState,
  onExport,
  onCancelExport,
}: ExportDialogProps) {
  const { locale, t } = useI18n();
  const stage = stageOf(project);
  const [name, setName] = useState('');
  const [part, setPart] = useState<'whole' | 'range'>('whole');
  const [start, setStart] = useState('0:00.0');
  const [end, setEnd] = useState(() => formatClock(durationSeconds));
  const [error, setError] = useState<string | null>(null);
  const rangeHint = useId();

  const status = exportState?.status ?? 'idle';
  const running = status === 'running';
  const pct = Math.max(0, Math.min(100, Math.round((exportState?.progress ?? 0) * 100)));
  const fps = project.fpsNumerator / project.fpsDenominator;
  const isReel = stage.width * 16 === stage.height * 9;
  const hasAudio = project.clips.some((clip) => {
    const track = project.tracks.find((t) => t.id === clip.trackId);
    const media = project.media.find((m) => m.id === clip.mediaId);
    return (
      !track?.muted && clip.volume !== 0 && (media?.kind === 'audio' || media?.kind === 'video')
    );
  });

  function submit() {
    setError(null);
    let range: ExportRange | undefined;
    if (part === 'range') {
      const startSec = parseClock(start);
      const endSec = parseClock(end);
      if (startSec === null || endSec === null) {
        setError(t('export.error.invalidRange'));
        return;
      }
      if (endSec <= startSec) {
        setError(t('export.error.endBeforeStart'));
        return;
      }
      if (startSec >= durationSeconds) {
        setError(t('export.error.startAfterTimeline'));
        return;
      }
      range = { startSec, endSec: Math.min(endSec, durationSeconds) };
    }
    const outputFilename = exportFilename(name) ?? undefined;
    onExport?.({ outputFilename, range });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('export.title')}
      size="sm"
      className="kator-export-dialog"
      footer={
        running ? (
          <Button
            size="md"
            variant="danger"
            disabled={!onCancelExport}
            onClick={() => onCancelExport?.()}
          >
            {t('export.cancelExport')}
          </Button>
        ) : (
          <>
            {durationSeconds <= 0 ? (
              <p className="kator-export__empty">{t('export.emptyTimeline')}</p>
            ) : null}
            <Button
              size="md"
              variant={status === 'completed' ? 'secondary' : 'export'}
              disabled={!onExport || durationSeconds <= 0}
              data-agent-confirm="Exports the timeline to a new MP4 file"
              onClick={submit}
            >
              <DownloadIcon size={16} />
              {status === 'failed'
                ? t('export.retryExport')
                : status === 'completed'
                  ? t('export.exportAgain')
                  : t('export.action')}
            </Button>
            {status === 'completed' && exportState?.fileUrl ? (
              <LinkButton
                variant="primary"
                size="md"
                href={`${exportState.fileUrl}&download=1`}
                download
              >
                <DownloadIcon size={16} />
                {t('export.download')}
              </LinkButton>
            ) : null}
          </>
        )
      }
    >
      <div className="kator-export" data-running={running ? 'true' : undefined}>
        <label className="kator-export__field">
          <span className="kator-section-label">{t('export.fileName')}</span>
          <span className="kator-export__filename">
            <Input
              ariaLabel={t('export.fileName')}
              size="md"
              placeholder={project.projectName}
              value={name}
              disabled={running}
              onValueChange={setName}
            />
            {/\.mp4$/i.test(name || project.projectName) ? null : (
              <span aria-hidden="true">.mp4</span>
            )}
          </span>
        </label>
        <div className="kator-export__field">
          <span className="kator-section-label">{t('export.rangeLabel')}</span>
          <Segmented
            ariaLabel={t('export.partAria')}
            size="lg"
            value={part}
            disabled={running}
            options={[
              { value: 'whole', label: t('export.wholeTimeline') },
              { value: 'range', label: t('export.customRange') },
            ]}
            onChange={setPart}
          />
        </div>
        {part === 'range' ? (
          <div className="kator-export__range" aria-describedby={rangeHint}>
            {(
              [
                ['start', t('export.start'), t('export.setStartToPlayhead'), start, setStart],
                ['end', t('export.end'), t('export.setEndToPlayhead'), end, setEnd],
              ] as const
            ).map(([edge, label, playheadTitle, value, set]) => (
              <label key={edge} className="kator-export__field">
                <span className="kator-section-label">{label}</span>
                <span className="kator-export__time">
                  <Input
                    ariaLabel={t('export.timeAria', { edge: label })}
                    size="md"
                    className="kator-num"
                    value={value}
                    disabled={running}
                    onValueChange={set}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={running}
                    title={playheadTitle}
                    onClick={() => set(formatClock(playheadSeconds))}
                  >
                    {t('export.atPlayhead')}
                  </Button>
                </span>
              </label>
            ))}
            <span id={rangeHint} className="kator-sr-only">
              {t('export.minutesAndSeconds')}
            </span>
          </div>
        ) : null}
        <dl className="kator-kv-list kator-export__summary">
          <dt>{t('export.picture')}</dt>
          <dd className="kator-num">
            {stage.width} × {stage.height}
            {isReel ? t('export.verticalTag') : ''}
          </dd>
          <dt>{t('export.timeline')}</dt>
          <dd className="kator-num">
            {formatTimecode(
              secondsToRationalTime(
                durationSeconds,
                project.fpsNumerator,
                project.fpsDenominator,
                'round',
              ),
            )}
            {` · ${t('header.fpsValue', { fps: Number.isInteger(fps) ? String(fps) : fps.toFixed(2) })}`}
          </dd>
          <dt>{t('export.sound')}</dt>
          <dd>{hasAudio ? t('export.soundIncluded') : t('export.soundNone')}</dd>
        </dl>
        {error ? <InlineError>{error}</InlineError> : null}
        {running ? (
          <div role="status">
            <Progress
              ariaLabel={t('export.progressAria')}
              label={pct >= 100 ? t('export.checkingFile') : t('export.rendering')}
              value={pct}
            />
          </div>
        ) : null}
        {status === 'failed' ? (
          <InlineError>{exportErrorText(exportState?.error, locale)}</InlineError>
        ) : null}
        {status === 'cancelled' ? <Notice tone="info">{t('export.cancelled')}</Notice> : null}
        {status === 'completed' ? (
          <div className="kator-export__result" role="status">
            <StatusBadge tone="success" label={t('export.exported')} />
            {exportState?.fileUrl ? (
              <video
                className="kator-export__player"
                src={exportState.fileUrl}
                controls
                preload="metadata"
                playsInline
                aria-label={t('export.exportedVideoAria')}
              />
            ) : null}
            {exportState?.outputPath ? (
              <p className="kator-muted kator-export__path">
                {t('export.savedAt', { path: exportState.outputPath })}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
