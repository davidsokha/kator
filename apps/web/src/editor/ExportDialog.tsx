import { useId, useState } from 'react';
import { secondsToRationalTime } from '@kator/core';
import type { ExportRange } from '../agent-client.js';
import { DownloadIcon } from '../ui/icons.js';
import { Button, Input, Modal, Segmented, StatusBadge } from '../ui/primitives.js';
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
export function exportErrorText(error: string | undefined): string {
  const code = error ?? '';
  if (!code) return 'Export failed. Check that the original files and disk space are available.';
  const known: readonly (readonly [part: string, text: string])[] = [
    ['INSUFFICIENT_DISK_SPACE', 'There is not enough free disk space. Free some and try again.'],
    ['EXPORT_FILE_EXISTS', 'A file with this name already exists. Choose another name.'],
    ['EXPORT_ALREADY_RUNNING', 'Another export is still running. Wait for it or cancel it.'],
    ['STALE_REVISION', 'The project changed while the export was starting. Try again.'],
    ['ORIGINAL_MEDIA_', 'An original file was changed or moved since it was imported.'],
    ['EXPORT_OUTPUT_', 'The finished file did not pass its check, so it was not saved. Try again.'],
  ];
  const match = known.find(([part]) => code.includes(part));
  return match
    ? `${match[1]} (${/[A-Z][A-Z_]{5,}/.exec(code)?.[0] ?? match[0]})`
    : `Export failed: ${code}`;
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
        setError('Write times as minutes and seconds, such as 1:24.5.');
        return;
      }
      if (endSec <= startSec) {
        setError('The end must come after the start.');
        return;
      }
      if (startSec >= durationSeconds) {
        setError('The start is after the end of the timeline.');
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
      title="Export MP4"
      size="sm"
      className="kator-export-dialog"
      footer={
        running ? (
          <Button variant="danger" disabled={!onCancelExport} onClick={() => onCancelExport?.()}>
            Cancel Export
          </Button>
        ) : (
          <>
            {durationSeconds <= 0 ? (
              <p className="kator-export__empty">Add media to the timeline to export.</p>
            ) : null}
            <Button
              variant={status === 'completed' ? 'secondary' : 'primary'}
              className={status === 'completed' ? undefined : 'kator-export-btn'}
              disabled={!onExport || durationSeconds <= 0}
              onClick={submit}
            >
              <DownloadIcon size={16} />
              {status === 'failed'
                ? 'Retry Export'
                : status === 'completed'
                  ? 'Export again'
                  : 'Export'}
            </Button>
            {status === 'completed' && exportState?.fileUrl ? (
              <a
                className="kator-btn kator-btn--primary kator-btn--md"
                href={`${exportState.fileUrl}&download=1`}
                download
              >
                <DownloadIcon size={16} />
                Download
              </a>
            ) : null}
          </>
        )
      }
    >
      <div className="kator-export" data-running={running ? 'true' : undefined}>
        <label className="kator-export__field">
          <span className="kator-section-label">File name</span>
          <span className="kator-export__filename">
            <Input
              ariaLabel="File name"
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
          <span className="kator-section-label">Export range</span>
          <Segmented
            ariaLabel="Part to export"
            value={part}
            disabled={running}
            options={[
              { value: 'whole', label: 'Whole timeline' },
              { value: 'range', label: 'Custom range' },
            ]}
            onChange={setPart}
          />
        </div>
        {part === 'range' ? (
          <div className="kator-export__range" aria-describedby={rangeHint}>
            {(
              [
                ['Start', start, setStart],
                ['End', end, setEnd],
              ] as const
            ).map(([label, value, set]) => (
              <label key={label} className="kator-export__field">
                <span className="kator-section-label">{label}</span>
                <span className="kator-export__time">
                  <Input
                    ariaLabel={`${label} time`}
                    className="kator-num"
                    value={value}
                    disabled={running}
                    onValueChange={set}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={running}
                    title={`Set the ${label.toLowerCase()} to the playhead`}
                    onClick={() => set(formatClock(playheadSeconds))}
                  >
                    At playhead
                  </Button>
                </span>
              </label>
            ))}
            <span id={rangeHint} className="kator-sr-only">
              Minutes and seconds
            </span>
          </div>
        ) : null}
        <dl className="kator-kv-list kator-export__summary">
          <dt>Picture</dt>
          <dd className="kator-num">
            {stage.width} × {stage.height}
            {isReel ? ' · 9:16 Vertical' : ''}
          </dd>
          <dt>Timeline</dt>
          <dd className="kator-num">
            {formatTimecode(
              secondsToRationalTime(
                durationSeconds,
                project.fpsNumerator,
                project.fpsDenominator,
                'round',
              ),
            )}
            {` · ${Number.isInteger(fps) ? String(fps) : fps.toFixed(2)} fps`}
          </dd>
          <dt>Sound</dt>
          <dd>{hasAudio ? 'Included' : 'None on the timeline'}</dd>
        </dl>
        {error ? (
          <p className="kator-form-error" role="alert">
            {error}
          </p>
        ) : null}
        {running ? (
          <div className="kator-export-popover__progress" role="status">
            <div className="kator-export-popover__progress-head">
              <span>{pct >= 100 ? 'Checking the file' : 'Rendering'}</span>
              <span className="kator-num">{pct}%</span>
            </div>
            <div className="kator-export-popover__progress-track">
              <div className="kator-export-popover__progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        ) : null}
        {status === 'failed' ? (
          <p className="kator-form-error" role="alert">
            {exportErrorText(exportState?.error)}
          </p>
        ) : null}
        {status === 'cancelled' ? (
          <p className="kator-muted" role="status">
            Export cancelled. Nothing was saved.
          </p>
        ) : null}
        {status === 'completed' ? (
          <div className="kator-export__result" role="status">
            <StatusBadge tone="success" label="Exported" />
            {exportState?.fileUrl ? (
              <video
                className="kator-export__player"
                src={exportState.fileUrl}
                controls
                preload="metadata"
                playsInline
                aria-label="Exported video"
              />
            ) : null}
            {exportState?.outputPath ? (
              <p className="kator-muted kator-export__path">
                Also saved at {exportState.outputPath}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
