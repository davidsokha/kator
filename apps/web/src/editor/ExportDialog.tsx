import { useId, useState } from 'react';
import { secondsToRationalTime } from '@kator/core';
import type { ExportRange } from '../agent-client.js';
import { invokeDesktop, isDesktopShell } from '../desktop-native.js';
import { translate, type SupportedLocale, useI18n } from '../i18n/index.js';
import { DownloadIcon, FolderOpenIcon } from '../ui/icons.js';
import {
  Button,
  InlineError,
  Input,
  Modal,
  Notice,
  Progress,
  Segmented,
  StatusBadge,
} from '../ui/primitives.js';
import { formatClock, parseClock } from './clock.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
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
  /** User-chosen save folder; omitted to use the project's default exports folder. */
  readonly outputDirectory?: string | undefined;
  readonly range?: ExportRange | undefined;
}

export interface ExportDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly project: WorkspaceProjectView;
  readonly durationSeconds: number;
  readonly playheadSeconds: number;
  readonly exportState: ExportState | undefined;
  /** The project's default exports folder, shown before a custom location is chosen. */
  readonly defaultExportDirectory?: string | undefined;
  /** Folder browser used when the native desktop picker is unavailable. */
  readonly listFolder?: ListFolder | undefined;
  readonly onExport: ((options: ExportOptions) => void) | undefined;
  readonly onCancelExport: (() => void) | undefined;
}

export const EXPORT_LOCATION_STORAGE_KEY = 'kator.export.location';

function readStoredExportLocation(): string {
  try {
    return window.localStorage.getItem(EXPORT_LOCATION_STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

function rememberExportLocation(path: string, defaultDirectory: string | undefined): void {
  try {
    const value = path.trim();
    if (value && value !== defaultDirectory) {
      window.localStorage.setItem(EXPORT_LOCATION_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(EXPORT_LOCATION_STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable; the chosen location still applies to this dialog.
  }
}

/** The folder containing a finished export file, on Windows or Unix paths. */
export function exportFolderFromPath(filePath: string | undefined): string | null {
  const value = filePath?.trim();
  if (!value) return null;
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  if (index < 0) return null;
  if (index === 0) return value[0] ?? null;
  if (index === 2 && value[1] === ':') return value.slice(0, 3);
  return value.slice(0, index);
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
    ['EXPORT_DIRECTORY_INVALID', 'export.error.EXPORT_DIRECTORY_INVALID'],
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
  defaultExportDirectory,
  listFolder,
  onExport,
  onCancelExport,
}: ExportDialogProps) {
  const { locale, t } = useI18n();
  const stage = stageOf(project);
  const [name, setName] = useState('');
  const [saveLocation, setSaveLocation] = useState(
    () => readStoredExportLocation() || defaultExportDirectory || '',
  );
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browsedFolder, setBrowsedFolder] = useState<string | null>(null);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [part, setPart] = useState<'whole' | 'range'>('whole');
  const [start, setStart] = useState('0:00.0');
  const [end, setEnd] = useState(() => formatClock(durationSeconds));
  const [error, setError] = useState<string | null>(null);
  const rangeHint = useId();
  const desktopAvailable = isDesktopShell();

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
    const trimmedLocation = saveLocation.trim();
    const outputDirectory =
      trimmedLocation && trimmedLocation !== defaultExportDirectory ? trimmedLocation : undefined;
    rememberExportLocation(outputDirectory ?? '', defaultExportDirectory);
    onExport?.({ outputFilename, outputDirectory, range });
  }

  async function chooseFolder() {
    setError(null);
    if (desktopAvailable) {
      setPickingFolder(true);
      try {
        const folder = await invokeDesktop<string | null>('pick_project_folder', {
          title: t('native.pickExportFolderTitle'),
        });
        if (folder) {
          setSaveLocation(folder);
          rememberExportLocation(folder, defaultExportDirectory);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setPickingFolder(false);
      }
      return;
    }
    if (listFolder) {
      setBrowsedFolder(null);
      setBrowserOpen(true);
    }
  }

  async function openExportFolder() {
    const folder = exportFolderFromPath(exportState?.outputPath);
    if (!folder) return;
    setError(null);
    if (!isDesktopShell()) {
      setError(t('export.openFolderDesktopOnly'));
      return;
    }
    try {
      await invokeDesktop('open_folder', { path: folder });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const outputFolder = exportFolderFromPath(exportState?.outputPath);

  return (
    <>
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
              {status === 'completed' && outputFolder ? (
                <Button variant="primary" size="md" onClick={() => void openExportFolder()}>
                  <FolderOpenIcon size={16} />
                  {t('export.openFolder')}
                </Button>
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
            <label className="kator-section-label" htmlFor={`${rangeHint}-save-location`}>
              {t('export.saveLocation')}
            </label>
            <span className="kator-export__save-location">
              <Input
                id={`${rangeHint}-save-location`}
                ariaLabel={t('export.saveLocation')}
                size="md"
                placeholder={defaultExportDirectory ?? t('export.defaultSaveLocation')}
                value={saveLocation}
                disabled={running}
                onValueChange={setSaveLocation}
              />
              <Button
                size="md"
                variant="secondary"
                className="kator-export__choose-folder"
                disabled={running || pickingFolder || (!desktopAvailable && !listFolder)}
                onClick={() => void chooseFolder()}
              >
                <FolderOpenIcon size={14} />
                <span>{t('export.chooseFolder')}</span>
              </Button>
            </span>
          </div>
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
      {browserOpen && listFolder ? (
        <Modal
          open
          onClose={() => setBrowserOpen(false)}
          title={t('export.chooseFolderTitle')}
          size="md"
          footer={
            <>
              <Button size="md" variant="ghost" onClick={() => setBrowserOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="md"
                variant="primary"
                disabled={!browsedFolder}
                onClick={() => {
                  if (!browsedFolder) return;
                  setSaveLocation(browsedFolder);
                  rememberExportLocation(browsedFolder, defaultExportDirectory);
                  setBrowserOpen(false);
                }}
              >
                {t('export.useFolder')}
              </Button>
            </>
          }
        >
          <FileBrowser listFolder={listFolder} mode="folder" onFolderChange={setBrowsedFolder} />
        </Modal>
      ) : null}
    </>
  );
}
