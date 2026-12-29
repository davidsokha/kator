import { useId, useState } from 'react';
import {
  EXPORT_PARTS_MAX,
  EXPORT_PART_MIN_SECONDS,
  planExportParts,
  type ExportPartRange,
  secondsToRationalTime,
} from '@kator/core';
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
import { flatProject } from './group-view.js';
import { formatTimecode, stageOf, type WorkspaceProjectView } from './workspace-store.js';

export interface ExportState {
  readonly status: 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';
  readonly progress: number;
  readonly outputPath?: string | undefined;
  /** Every file of a split export; `outputPath` is the first. */
  readonly outputPaths?: readonly string[] | undefined;
  readonly partCount?: number | undefined;
  readonly currentPart?: number | undefined;
  readonly peakDb?: number | undefined;
  readonly error?: string | undefined;
  /** Signed URL of the finished file. */
  readonly fileUrl?: string | undefined;
}

/** Peaks a little over 0 dB are common in finished music; from here on the limit is audible. */
export const LOUD_PEAK_DB = 1;

export interface ExportOptions {
  readonly outputFilename?: string | undefined;
  /** User-chosen save folder; omitted to use the project's default exports folder. */
  readonly outputDirectory?: string | undefined;
  readonly range?: ExportRange | undefined;
  /** Saves consecutive files of this many seconds. */
  readonly splitSec?: number | undefined;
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

/** The folder the user last chose to export to; empty for the default one. */
export function readStoredExportLocation(): string {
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

/** A part length: a plain number is minutes (`7.5`), a colon makes it a time (`7:30`). */
export function parsePartLength(text: string): number | null {
  const value = text.trim();
  if (value.includes(':')) return parseClock(value);
  return /^\d+(?:[.,]\d+)?$/.test(value) ? Number(value.replace(',', '.')) * 60 : null;
}

/** A part's length to the second: `5:00`, `1:05:00`. */
function formatPartLength(seconds: number): string {
  const total = Math.max(1, Math.round(seconds));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return `${hours ? `${String(hours)}:${pad(minutes)}` : String(minutes)}:${pad(total % 60)}`;
}

const PART_MINUTES = ['1', '5', '10'] as const;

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
    ['EXPORT_SPLIT_TOO_MANY_PARTS', 'export.error.EXPORT_SPLIT_TOO_MANY_PARTS'],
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
  const { locale, t, tPlural } = useI18n();
  const stage = stageOf(project);
  const [name, setName] = useState('');
  const [saveLocation, setSaveLocation] = useState(
    () => readStoredExportLocation() || defaultExportDirectory || '',
  );
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browsedFolder, setBrowsedFolder] = useState<string | null>(null);
  const [pickingFile, setPickingFile] = useState(false);
  const [part, setPart] = useState<'whole' | 'range' | 'split'>('whole');
  const [partLength, setPartLength] = useState<(typeof PART_MINUTES)[number] | 'custom'>('5');
  const [customLength, setCustomLength] = useState('5');
  const [start, setStart] = useState('0:00.0');
  const [end, setEnd] = useState(() => formatClock(durationSeconds));
  const [error, setError] = useState<string | null>(null);
  const rangeHint = useId();
  const partHint = useId();
  const [playingPart, setPlayingPart] = useState(0);
  const desktopAvailable = isDesktopShell();

  const status = exportState?.status ?? 'idle';
  const [editingAgain, setEditingAgain] = useState(false);
  const completed = status === 'completed' && !editingAgain;
  const running = status === 'running';
  const pct = Math.max(0, Math.min(100, Math.round((exportState?.progress ?? 0) * 100)));
  const fps = project.fpsNumerator / project.fpsDenominator;
  const isReel = stage.width * 16 === stage.height * 9;
  const sounding = flatProject(project);
  const hasAudio = sounding.clips.some((clip) => {
    const track = sounding.tracks.find((t) => t.id === clip.trackId);
    const media = project.media.find((m) => m.id === clip.mediaId);
    return (
      !track?.muted &&
      (clip.volume !== 0 || clip.keyframes?.some((item) => item.volume)) &&
      (media?.kind === 'audio' || media?.kind === 'video')
    );
  });

  const splitSec =
    part === 'split' ? parsePartLength(partLength === 'custom' ? customLength : partLength) : null;
  let parts: readonly ExportPartRange[] = [];
  let splitError: string | null = null;
  if (part === 'split' && durationSeconds > 0) {
    if (splitSec === null || splitSec < EXPORT_PART_MIN_SECONDS) {
      splitError = t('export.error.invalidPartLength');
    } else {
      try {
        parts = planExportParts({ startSec: 0, endSec: durationSeconds }, splitSec, fps);
      } catch {
        splitError = t('export.error.tooManyParts', { count: EXPORT_PARTS_MAX });
      }
    }
  }
  const seconds = (range: ExportPartRange) => formatPartLength(range.endSec - range.startSec);
  const splitSummary =
    parts.length === 0
      ? null
      : parts.length === 1
        ? t('export.splitOne')
        : seconds(parts[0]!) === seconds(parts.at(-1)!)
          ? t('export.splitEven', { count: parts.length, length: seconds(parts[0]!) })
          : t('export.splitUneven', {
              count: parts.length,
              length: seconds(parts[0]!),
              last: seconds(parts.at(-1)!),
            });

  const from = part !== 'range' ? 0 : parseClock(start);
  const to = part !== 'range' ? durationSeconds : parseClock(end);
  const selectedDuration = from === null || to === null ? 0 : Math.min(to, durationSeconds) - from;

  async function submit() {
    setError(null);
    setPlayingPart(0);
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
    if (splitError) return;
    const split = splitSec === null ? {} : { splitSec };
    if (desktopAvailable) {
      setPickingFile(true);
      try {
        const picked = await invokeDesktop<[string, string] | null>('pick_export_file', {
          title: t('export.title'),
          filename: exportFilename(name || project.projectName) ?? 'Kator.mp4',
        });
        if (!picked) return;
        const [outputDirectory, filename] = picked;
        const outputFilename = exportFilename(filename);
        if (!outputFilename || outputFilename !== filename.replace(/\.mp4$/i, '') + '.mp4') {
          setError(t('export.invalidFilename'));
          return;
        }
        setName(outputFilename);
        rememberExportLocation(outputDirectory, defaultExportDirectory);
        setEditingAgain(false);
        onExport?.({ outputFilename, outputDirectory, range, ...split });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setPickingFile(false);
      }
      return;
    }
    const outputFilename = exportFilename(name) ?? undefined;
    const trimmedLocation = saveLocation.trim();
    const outputDirectory =
      trimmedLocation && trimmedLocation !== defaultExportDirectory ? trimmedLocation : undefined;
    rememberExportLocation(outputDirectory ?? '', defaultExportDirectory);
    setEditingAgain(false);
    onExport?.({ outputFilename, outputDirectory, range, ...split });
  }

  function chooseFolder() {
    setError(null);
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

  const partFiles = exportState?.outputPaths;
  const shownPart = partFiles && playingPart < partFiles.length ? playingPart : 0;
  const outputFolder = exportFolderFromPath(exportState?.outputPath);

  return (
    <>
      <Modal
        open={open}
        onClose={() => {
          if (!pickingFile) onClose();
        }}
        title={t('export.title')}
        size="md"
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
              {completed ? (
                <Button
                  size="md"
                  variant="secondary"
                  onClick={() => {
                    setEditingAgain(true);
                    setError(null);
                  }}
                >
                  {t('export.exportAgain')}
                </Button>
              ) : (
                <Button
                  size="md"
                  variant="export"
                  disabled={!onExport || durationSeconds <= 0 || pickingFile || splitError !== null}
                  data-agent-confirm="Exports the timeline to a new MP4 file"
                  onClick={() => void submit()}
                >
                  <DownloadIcon size={16} />
                  {status === 'failed' ? t('export.retryExport') : t('export.action')}
                </Button>
              )}
              {completed && outputFolder ? (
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
          {!running && !completed ? (
            <>
              {!desktopAvailable ? (
                <>
                  {' '}
                  <label className="kator-export__field">
                    <span className="kator-section-label">{t('export.fileName')}</span>
                    <span className="kator-export__filename">
                      <Input
                        ariaLabel={t('export.fileName')}
                        size="md"
                        placeholder={project.projectName}
                        value={name}
                        onValueChange={setName}
                      />
                      {/\.mp4$/i.test(name || project.projectName) ? null : (
                        <span aria-hidden="true">.mp4</span>
                      )}
                    </span>
                  </label>
                  <div className="kator-export__field">
                    <div className="kator-export__destination">
                      <label className="kator-section-label" htmlFor={`${rangeHint}-save-location`}>
                        {t('export.saveLocation')}
                      </label>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="kator-export__choose-folder"
                        disabled={!listFolder}
                        onClick={() => void chooseFolder()}
                      >
                        <FolderOpenIcon size={14} />
                        <span>{t('export.chooseFolder')}</span>
                      </Button>
                    </div>
                    <span
                      className="kator-export__save-location"
                      title={saveLocation || defaultExportDirectory}
                    >
                      <Input
                        id={`${rangeHint}-save-location`}
                        ariaLabel={t('export.saveLocation')}
                        size="md"
                        placeholder={defaultExportDirectory ?? t('export.defaultSaveLocation')}
                        value={saveLocation}
                        onValueChange={setSaveLocation}
                      />
                    </span>
                  </div>
                </>
              ) : null}
              <div className="kator-export__field">
                <span className="kator-section-label">{t('export.rangeLabel')}</span>
                <Segmented
                  ariaLabel={t('export.partAria')}
                  size="lg"
                  value={part}
                  options={[
                    { value: 'whole', label: t('export.wholeTimeline') },
                    { value: 'range', label: t('export.customRange') },
                    { value: 'split', label: t('export.splitParts') },
                  ]}
                  onChange={setPart}
                />
              </div>
              {part === 'split' ? (
                <div className="kator-export__field">
                  <span className="kator-section-label">{t('export.partLength')}</span>
                  <Segmented
                    ariaLabel={t('export.partLength')}
                    size="lg"
                    value={partLength}
                    options={[
                      ...PART_MINUTES.map((minutes) => ({
                        value: minutes,
                        label: t('export.partMinutes', { minutes }),
                      })),
                      { value: 'custom' as const, label: t('export.partCustom') },
                    ]}
                    onChange={setPartLength}
                  />
                  {partLength === 'custom' ? (
                    <div className="kator-export__custom">
                      <Input
                        ariaLabel={t('export.partCustomLength')}
                        ariaDescribedBy={partHint}
                        invalid={splitError !== null}
                        autoFocus
                        size="md"
                        className="kator-num"
                        value={customLength}
                        onValueChange={setCustomLength}
                      />
                      <span id={partHint} className="kator-muted">
                        {t('export.partCustomHint')}
                      </span>
                    </div>
                  ) : null}
                  {splitError ? <InlineError>{splitError}</InlineError> : null}
                  {splitSummary ? (
                    <div className="kator-export__parts">
                      {parts.length > 1 ? (
                        <div
                          className="kator-export__parts-bar"
                          data-dense={parts.length > 20 ? 'true' : undefined}
                          aria-hidden="true"
                        >
                          {parts.map((range, i) => (
                            <span
                              key={range.startSec}
                              style={{ flexGrow: range.endSec - range.startSec }}
                            >
                              {parts.length > 20 ? null : i + 1}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <p className="kator-num" role="status">
                        {splitSummary}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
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
                          onValueChange={set}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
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
            </>
          ) : null}
          {!completed ? (
            <dl className="kator-export__summary">
              <div>
                <dt>{t('export.picture')}</dt>
                <dd className="kator-num">
                  {stage.width} × {stage.height}
                  {isReel ? t('export.verticalTag') : ''}
                </dd>
              </div>
              <div>
                <dt>{t('export.duration')}</dt>
                <dd className="kator-num">
                  {selectedDuration > 0
                    ? formatTimecode(
                        secondsToRationalTime(
                          selectedDuration,
                          project.fpsNumerator,
                          project.fpsDenominator,
                          'round',
                        ),
                      )
                    : '—'}
                  {` · ${t('header.fpsValue', { fps: Number.isInteger(fps) ? String(fps) : fps.toFixed(2) })}`}
                </dd>
              </div>
              <div>
                <dt>{t('export.sound')}</dt>
                <dd>{hasAudio ? t('export.soundIncluded') : t('export.soundNone')}</dd>
              </div>
            </dl>
          ) : null}
          {error ? <InlineError>{error}</InlineError> : null}
          {running ? (
            <div role="status">
              <Progress
                ariaLabel={t('export.progressAria')}
                label={
                  pct >= 100
                    ? t('export.checkingFile')
                    : exportState?.partCount && exportState.currentPart
                      ? t('export.renderingPart', {
                          part: exportState.currentPart,
                          count: exportState.partCount,
                        })
                      : t('export.rendering')
                }
                value={pct}
              />
            </div>
          ) : null}
          {status === 'failed' ? (
            <InlineError>{exportErrorText(exportState?.error, locale)}</InlineError>
          ) : null}
          {status === 'cancelled' ? <Notice tone="info">{t('export.cancelled')}</Notice> : null}
          {completed ? (
            <div className="kator-export__result" role="status">
              <StatusBadge
                tone="success"
                label={
                  exportState?.outputPaths
                    ? tPlural('export.exportedFiles', exportState.outputPaths.length)
                    : t('export.exported')
                }
              />
              {exportState?.fileUrl ? (
                <video
                  className="kator-export__player"
                  src={
                    partFiles
                      ? `${exportState.fileUrl}&part=${String(shownPart + 1)}`
                      : exportState.fileUrl
                  }
                  controls
                  preload="metadata"
                  playsInline
                  aria-label={
                    partFiles
                      ? t('export.partVideoAria', { part: shownPart + 1 })
                      : t('export.exportedVideoAria')
                  }
                />
              ) : null}
              {exportState?.outputPaths ? (
                <>
                  <p className="kator-muted kator-export__path">
                    {t('export.partsSavedIn', { path: outputFolder ?? '' })}
                  </p>
                  <ul className="kator-export__files">
                    {exportState.outputPaths.map((file, i) => (
                      <li key={file}>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-pressed={i === shownPart}
                          title={t('export.showPart', { part: i + 1 })}
                          onClick={() => setPlayingPart(i)}
                        >
                          {file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : exportState?.outputPath ? (
                <p className="kator-muted kator-export__path">
                  {t('export.savedAt', { path: exportState.outputPath })}
                </p>
              ) : null}
              {(exportState?.peakDb ?? 0) >= LOUD_PEAK_DB ? (
                <Notice tone="warning">
                  {t('export.tooLoud', { db: exportState!.peakDb!.toFixed(1) })}
                </Notice>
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
