import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import type { CaptionCue, CaptionStyle } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  MAX_SPEAKER_CHARS,
  MIN_CAPTION_MS,
  captionTextProblem,
  formatSrt,
  normalizeCaptionText,
  normalizeSpeaker,
  parseSrt,
  type SrtParseResult,
} from '@kator/core';
import {
  AlertTriangleIcon,
  DownloadIcon,
  FolderOpenIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  StopIcon,
  TrashIcon,
} from '../ui/icons.js';
import {
  Button,
  EmptyState,
  IconButton,
  RangeField,
  Segmented,
  ToggleButton,
} from '../ui/primitives.js';
import type { WorkspaceDraft } from './clip-draft.js';
import { formatClock, parseClock } from './clock.js';
import {
  captionCuesOf,
  captionTrackOf,
  planCaptionStyle,
  planReplaceCaptions,
  planReplaceText,
  planSetCaption,
  type CaptionText,
  type EditPlan,
  type PlannedEdit,
} from './edit-planning.js';
import {
  MAX_LETTERS_PER_SECOND,
  countMatches,
  isTooFast,
  readingSpeed,
  scriptLeftovers,
  speakerColors,
  type LineFilter,
} from './script-lines.js';
import type { WorkspaceProjectView } from './workspace-store.js';

const NEW_CAPTION_MS = 2000;
const COLORS: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'FFFFFF', label: 'White' },
  { value: 'FFE14D', label: 'Yellow' },
  { value: '7FE3FF', label: 'Blue' },
  { value: '9CF28A', label: 'Green' },
];

/**
 * Where a new subtitle goes: from the playhead, or from the end of the one already there, up to
 * the next one. Null when there is no room.
 */
export function newCaptionSpan(
  cues: readonly CaptionText[],
  playheadMs: number,
): { readonly startMs: number; readonly endMs: number } | null {
  let startMs = Math.max(0, Math.floor(playheadMs));
  for (const cue of cues) {
    if (cue.startMs <= startMs && cue.endMs > startMs) startMs = cue.endMs;
  }
  const next = cues.find((cue) => cue.startMs >= startMs);
  const endMs = Math.min(startMs + NEW_CAPTION_MS, next?.startMs ?? Number.POSITIVE_INFINITY);
  return endMs - startMs >= MIN_CAPTION_MS ? { startMs, endMs } : null;
}

/** Decodes a subtitle file: UTF-8, or UTF-16 when it says so. Null when it is neither. */
export function decodeSubtitleFile(bytes: Uint8Array): string | null {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : null;
  try {
    return new TextDecoder(utf16 ?? 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

interface CueRowProps {
  readonly cue: CaptionCue;
  readonly index: number;
  readonly current: boolean;
  readonly selected: boolean;
  readonly overlaps: boolean;
  readonly playing: boolean;
  readonly disabled: boolean;
  /** Speaker's colour number, when the line has one. */
  readonly color: number | undefined;
  readonly speakersId: string;
  readonly onSelect: (cue: CaptionCue) => void;
  readonly onPlay: (cue: CaptionCue) => void;
  /** Returns why the change was refused, or null. */
  readonly onChange: (cue: CaptionCue) => string | null;
  readonly onRemove: (clipId: string) => void;
}

/** Moves to the same field one line down; leaving a field saves it. */
function focusNextLine(input: HTMLElement, field: 'speaker' | 'text') {
  const next = input
    .closest('li')
    ?.nextElementSibling?.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (next) next.focus();
  else input.blur();
}

const CueRow = memo(function CueRow({
  cue,
  index,
  current,
  selected,
  overlaps,
  playing,
  disabled,
  color,
  speakersId,
  onSelect,
  onPlay,
  onChange,
  onRemove,
}: CueRowProps) {
  const [text, setText] = useState(cue.text);
  const [error, setError] = useState<string | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => setText(cue.text), [cue.text]);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const commitText = () => {
    if (normalizeCaptionText(text) === cue.text) {
      setText(cue.text);
      setError(null);
      return;
    }
    setError(onChange({ ...cue, text }));
  };
  const commitTime = (edge: 'startMs' | 'endMs', input: HTMLInputElement) => {
    const shown = formatClock(cue[edge] / 1000, 2);
    if (input.value === shown) return;
    const seconds = parseClock(input.value);
    if (seconds === null) {
      setError('Write times as minutes and seconds, such as 1:24.50.');
      input.value = shown;
      return;
    }
    const problem = onChange({ ...cue, [edge]: Math.round(seconds * 1000) });
    setError(problem);
    if (problem) input.value = shown;
  };
  const commitSpeaker = (input: HTMLInputElement) => {
    const speaker = normalizeSpeaker(input.value);
    if (speaker === cue.speaker) {
      input.value = cue.speaker ?? '';
      return;
    }
    setError(onChange({ ...cue, speaker }));
  };

  const name = `Subtitle ${String(index + 1)}`;
  // Follows the text while it is written, before it is saved.
  const draft = { ...cue, text };
  const fast = isTooFast(draft);
  const speed = Math.round(readingSpeed(draft));
  return (
    <li
      ref={rowRef}
      className="kator-cue"
      data-current={current ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      onFocus={() => {
        if (!selected) onSelect(cue);
      }}
    >
      <button
        type="button"
        className="kator-cue__number kator-num"
        aria-label={`Go to subtitle ${String(index + 1)}`}
        title="Go to this subtitle"
        onClick={() => onSelect(cue)}
      >
        {index + 1}
      </button>
      <IconButton
        className="kator-cue__play"
        aria-label={playing ? `Stop subtitle ${String(index + 1)}` : `Play ${name.toLowerCase()}`}
        title={playing ? 'Stop' : 'Play this line'}
        onClick={() => onPlay(cue)}
      >
        {playing ? <StopIcon size={12} /> : <PlayIcon size={12} />}
      </IconButton>
      {(['startMs', 'endMs'] as const).map((edge) => (
        <input
          key={`${edge}-${String(cue[edge])}`}
          className={`kator-cue__time kator-cue__time--${edge === 'startMs' ? 'start' : 'end'} kator-num`}
          aria-label={`${name} ${edge === 'startMs' ? 'start' : 'end'}`}
          defaultValue={formatClock(cue[edge] / 1000, 2)}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onBlur={(event) => commitTime(edge, event.currentTarget)}
        />
      ))}
      <span
        className="kator-cue__speaker"
        style={
          color
            ? ({ '--kator-cue-speaker': `var(--kator-speaker-${String(color)})` } as CSSProperties)
            : undefined
        }
        title={cue.speaker}
      >
        <span className="kator-cue__dot" data-set={color ? 'true' : undefined} aria-hidden="true" />
        <input
          key={cue.speaker ?? ''}
          data-field="speaker"
          aria-label={`${name} speaker`}
          placeholder="Speaker"
          list={speakersId}
          maxLength={MAX_SPEAKER_CHARS}
          defaultValue={cue.speaker ?? ''}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              focusNextLine(event.currentTarget, 'speaker');
            } else if (event.key === 'Escape') {
              event.stopPropagation();
              event.currentTarget.value = cue.speaker ?? '';
            }
          }}
          onBlur={(event) => commitSpeaker(event.currentTarget)}
        />
      </span>
      <textarea
        className="kator-cue__text"
        data-field="text"
        aria-label={`${name} text`}
        rows={Math.min(4, Math.max(1, text.split('\n').length))}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            const problem = captionTextProblem(text);
            if (problem) setError(problem);
            else focusNextLine(event.currentTarget, 'text');
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            setText(cue.text);
            setError(null);
          }
        }}
      />
      <span
        className="kator-cue__speed kator-num"
        data-fast={fast ? 'true' : undefined}
        title={
          fast
            ? `Too fast to read: ${String(speed)} letters a second. Aim for ${String(MAX_LETTERS_PER_SECOND)} or fewer: shorten the text or make the line longer.`
            : `${String(speed)} letters a second`
        }
      >
        {fast ? <AlertTriangleIcon size={12} /> : null}
        {speed}/s
        {fast ? <span className="kator-sr-only"> too fast to read</span> : null}
      </span>
      <IconButton
        className="kator-cue__delete"
        aria-label={`Delete subtitle ${String(index + 1)}`}
        title="Delete"
        disabled={disabled}
        onClick={() => onRemove(cue.clipId)}
      >
        <TrashIcon size={14} />
      </IconButton>
      {error ? (
        <p className="kator-cue__note kator-form-error" role="alert">
          {error}
        </p>
      ) : overlaps ? (
        <p className="kator-cue__note kator-form-notice">
          Overlaps the next subtitle, so both are drawn at once.
        </p>
      ) : null}
    </li>
  );
});

/** A subtitle being written. It outlives the panel, so switching tabs does not lose the text. */
export interface NewLineDraft {
  readonly projectId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface CaptionsPanelProps {
  readonly project: WorkspaceProjectView;
  readonly playheadSeconds: number;
  /** End of the last video or sound clip. */
  readonly mediaEndSeconds: number;
  readonly selectedClipIds: readonly string[];
  readonly disabled: boolean;
  readonly onSeekSeconds: (seconds: number) => void;
  readonly onSelectClip: (clipId: string) => void;
  readonly onPlayLine: (cue: CaptionCue) => void;
  /** The line being played on its own, if any. */
  readonly playingClipId?: string | undefined;
  /** Shown as a wide table rather than a side list. */
  readonly table?: boolean | undefined;
  readonly newLineRef?: RefObject<NewLineDraft | null> | undefined;
  readonly onDraft: (draft: WorkspaceDraft | null) => void;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
}

/** Subtitles as a list to write, time, style, import and save. */
export function CaptionsPanel({
  project,
  playheadSeconds,
  mediaEndSeconds,
  selectedClipIds,
  disabled,
  onSeekSeconds,
  onSelectClip,
  onPlayLine,
  playingClipId,
  table = false,
  newLineRef,
  onDraft,
  onSubmitEdit,
}: CaptionsPanelProps) {
  const cues = useMemo(() => captionCuesOf(project), [project]);
  const track = captionTrackOf(project);
  const style = track?.captionStyle ?? DEFAULT_CAPTION_STYLE;
  const locked = disabled || Boolean(track?.locked);
  const [adding, setAdding] = useState<NewLineDraft | null>(() =>
    newLineRef?.current?.projectId === project.projectId ? newLineRef.current : null,
  );
  useEffect(() => {
    if (newLineRef) newLineRef.current = adding;
  }, [adding, newLineRef]);
  const [filter, setFilter] = useState<LineFilter>('all');
  const [find, setFind] = useState<string | null>(null);
  const [replacement, setReplacement] = useState('');
  const speakersId = useId();
  const [notice, setNotice] = useState<string | null>(null);
  const [replaced, setReplaced] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<{ name: string; parsed: SrtParseResult } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const playheadMs = playheadSeconds * 1000;

  const send = (plan: EditPlan): string | null => {
    if (!plan.ok) return plan.reason === 'No change.' ? null : plan.reason;
    void onSubmitEdit(plan);
    return null;
  };

  // Stable handlers, so moving the playhead does not redraw every row.
  const latest = useRef({ project, send, onSeekSeconds, onSelectClip, onPlayLine });
  latest.current = { project, send, onSeekSeconds, onSelectClip, onPlayLine };
  const [handlers] = useState(() => ({
    select: (cue: CaptionCue) => {
      latest.current.onSelectClip(cue.clipId);
      latest.current.onSeekSeconds(cue.startMs / 1000);
    },
    play: (cue: CaptionCue) => latest.current.onPlayLine(cue),
    change: (cue: CaptionCue) => latest.current.send(planSetCaption(latest.current.project, cue)),
    remove: (clipId: string) => {
      latest.current.send({
        ok: true,
        commands: [{ kind: 'removeClip', clipId }],
        preview: { start: 0, length: 0 },
        summary: 'Delete subtitle',
      });
    },
  }));

  function startAdding() {
    setNotice(null);
    const span = newCaptionSpan(cues, playheadMs);
    if (!span) {
      setNotice('There is no room here. Move the playhead to a gap between subtitles.');
      return;
    }
    setAdding({ ...span, projectId: project.projectId, text: '' });
  }

  function saveNew() {
    if (!adding) return;
    if (!normalizeCaptionText(adding.text)) {
      setAdding(null);
      return;
    }
    const problem = send(planSetCaption(project, adding));
    setNotice(problem);
    if (!problem) setAdding(null);
  }

  async function readFile(file: File) {
    setNotice(null);
    if (file.size > 5 * 1024 * 1024) {
      setNotice('That file is too large to be a subtitle file.');
      return;
    }
    const text = decodeSubtitleFile(new Uint8Array(await file.arrayBuffer()));
    if (text === null) {
      setNotice('That file is not saved as UTF-8. Save it as UTF-8 and import it again.');
      return;
    }
    const parsed = parseSrt(text);
    if (parsed.cues.length === 0) {
      setNotice('No subtitles were found. Choose an .srt file.');
      return;
    }
    if (cues.length > 0) {
      setIncoming({ name: file.name, parsed });
      return;
    }
    replaceWith(parsed);
  }

  function replaceWith(parsed: SrtParseResult) {
    const problem = send(planReplaceCaptions(project, parsed.cues));
    setIncoming(null);
    setNotice(problem ?? (parsed.warnings.length ? parsed.warnings.join(' ') : null));
  }

  function saveSrt() {
    const url = URL.createObjectURL(
      new Blob([formatSrt(cues)], { type: 'application/x-subrip;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${project.projectName.replace(/[\\/:*?"<>|]/g, '-')}.srt`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  const commitStyle = (next: CaptionStyle) => {
    setNotice(send(planCaptionStyle(project, next)));
    onDraft(null);
  };
  const draftStyle = (next: CaptionStyle) => onDraft({ kind: 'captionStyle', style: next });
  const colors = useMemo(() => speakerColors(cues), [cues]);
  const leftovers = useMemo(() => scriptLeftovers(project, cues), [project, cues]);
  const filters: readonly { readonly id: LineFilter; readonly label: string }[] = [
    { id: 'all', label: `${String(cues.length)} ${cues.length === 1 ? 'line' : 'lines'}` },
    { id: 'fast', label: `${String(leftovers.fast.size)} too fast` },
    { id: 'untranslated', label: `${String(leftovers.untranslated.size)} not in Khmer` },
    { id: 'unvoiced', label: `${String(leftovers.unvoiced.size)} without voice` },
  ];
  // Once the last flagged line is fixed, the whole script comes back.
  const activeFilter = filter !== 'all' && leftovers[filter].size > 0 ? filter : 'all';
  const matches = find?.trim() ? cues.reduce((sum, cue) => sum + countMatches(cue, find), 0) : 0;
  const shown = cues
    .map((cue, index) => ({ cue, index }))
    .filter(
      ({ cue }) =>
        (activeFilter === 'all' || leftovers[activeFilter].has(cue.clipId)) &&
        (!find?.trim() || countMatches(cue, find) > 0),
    );
  const closeFind = () => {
    setFind(null);
    setReplacement('');
  };
  const late = cues.filter((cue) => cue.startMs / 1000 >= mediaEndSeconds).length;
  const addingProblem = adding?.text.trim() ? captionTextProblem(adding.text) : null;

  return (
    <div className="kator-captions" data-table={table ? 'true' : undefined}>
      <div className="kator-captions__bar">
        <Button size="sm" variant="primary" disabled={locked} onClick={startAdding}>
          <PlusIcon size={14} />
          <span>Add at playhead</span>
        </Button>
        <span className="kator-modal__spacer" />
        <Button
          size="sm"
          variant="ghost"
          disabled={locked}
          title="Import an .srt subtitle file"
          onClick={() => fileRef.current?.click()}
        >
          <FolderOpenIcon size={14} />
          <span>Import</span>
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={cues.length === 0}
          title="Save the subtitles as an .srt file"
          onClick={saveSrt}
        >
          <DownloadIcon size={14} />
          <span>Save</span>
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".srt,application/x-subrip,text/plain"
          hidden
          aria-label="Subtitle file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void readFile(file);
          }}
        />
      </div>

      {incoming ? (
        <div className="kator-captions__confirm" role="alertdialog" aria-label="Replace subtitles">
          <p>
            Replace the {cues.length} {cues.length === 1 ? 'subtitle' : 'subtitles'} here with{' '}
            {incoming.parsed.cues.length} from {incoming.name}?
          </p>
          <div className="kator-row">
            <Button size="sm" variant="primary" onClick={() => replaceWith(incoming.parsed)}>
              Replace
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setIncoming(null)}>
              Keep mine
            </Button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className="kator-form-notice" role="status">
          {notice}
        </p>
      ) : null}
      {late > 0 && mediaEndSeconds > 0 ? (
        <p className="kator-form-notice">
          {late} {late === 1 ? 'subtitle starts' : 'subtitles start'} after the video ends.
        </p>
      ) : null}

      {adding ? (
        <div className="kator-cue kator-cue--new">
          <div className="kator-cue__head kator-num kator-muted">
            {formatClock(adding.startMs / 1000, 2)} – {formatClock(adding.endMs / 1000, 2)}
          </div>
          <textarea
            className="kator-cue__text"
            aria-label="New subtitle text"
            placeholder="សរសេរអក្សររត់"
            autoFocus
            rows={2}
            value={adding.text}
            onChange={(event) => setAdding({ ...adding, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                saveNew();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setAdding(null);
              }
            }}
          />
          {addingProblem ? (
            <p className="kator-form-error" role="alert">
              {addingProblem}
            </p>
          ) : null}
          <div className="kator-row">
            <Button
              size="sm"
              variant="primary"
              disabled={!adding.text.trim() || addingProblem !== null}
              onClick={saveNew}
            >
              Add subtitle
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {cues.length === 0 && !adding ? (
        <EmptyState
          title="No subtitles yet"
          description="Write them here as you watch, or import an .srt file. Khmer and English both work."
        />
      ) : null}

      {cues.length > 0 ? (
        <>
          <div className="kator-script-bar" role="group" aria-label="Show lines">
            {filters
              .filter(({ id }) => id === 'all' || leftovers[id].size > 0)
              .map(({ id, label }) => (
                <ToggleButton
                  key={id}
                  variant="ghost"
                  pressed={activeFilter === id}
                  onPressedChange={() => setFilter(id)}
                >
                  <span>{label}</span>
                </ToggleButton>
              ))}
            <span className="kator-modal__spacer" />
            <ToggleButton
              variant="ghost"
              pressed={find !== null}
              aria-label="Find and replace"
              title="Find and replace"
              onPressedChange={(open) => {
                setReplaced(null);
                if (open) setFind('');
                else closeFind();
              }}
            >
              <SearchIcon size={14} />
            </ToggleButton>
          </div>
          {find !== null ? (
            <form
              className="kator-script-find"
              role="search"
              aria-label="Find and replace"
              onSubmit={(event) => {
                event.preventDefault();
                const problem = send(planReplaceText(project, find, replacement));
                setNotice(problem);
                if (problem) return;
                setReplaced(
                  `Replaced ${String(matches)} ${matches === 1 ? 'match' : 'matches'}. Undo brings ${matches === 1 ? 'it' : 'them'} back.`,
                );
                closeFind();
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                closeFind();
              }}
            >
              <input
                className="kator-input"
                aria-label="Find"
                placeholder="Find"
                autoFocus
                value={find}
                onChange={(event) => setFind(event.target.value)}
              />
              <input
                className="kator-input"
                aria-label="Replace with"
                placeholder="Replace with"
                value={replacement}
                disabled={locked}
                onChange={(event) => setReplacement(event.target.value)}
              />
              <Button size="sm" type="submit" disabled={locked || matches === 0}>
                Replace {matches}
              </Button>
            </form>
          ) : null}
          {replaced ? (
            <p className="kator-inspector-hint" role="status">
              {replaced}
            </p>
          ) : null}
          <details className="kator-captions__style" open={!table}>
            <summary className="kator-section-label">Style</summary>
            <Segmented
              ariaLabel="Subtitle background"
              value={style.preset}
              disabled={locked}
              options={[
                { value: 'outline', label: 'Outline' },
                { value: 'box', label: 'Box' },
              ]}
              onChange={(preset) => commitStyle({ ...style, preset })}
            />
            <RangeField
              label="Size"
              value={style.size}
              min={3}
              max={12}
              step={0.5}
              unit="%"
              disabled={locked}
              onChange={(size) => draftStyle({ ...style, size })}
              onCommit={(size) => commitStyle({ ...style, size })}
            />
            <RangeField
              label="Height"
              value={style.bottom}
              min={2}
              max={90}
              step={1}
              unit="%"
              disabled={locked}
              onChange={(bottom) => draftStyle({ ...style, bottom })}
              onCommit={(bottom) => commitStyle({ ...style, bottom })}
            />
            <div className="kator-captions__colors" role="group" aria-label="Subtitle color">
              <span className="kator-range-field__label">Color</span>
              {COLORS.map((color) => (
                <button
                  key={color.value}
                  type="button"
                  className="kator-swatch"
                  aria-label={color.label}
                  title={color.label}
                  aria-pressed={style.color.toUpperCase() === color.value}
                  disabled={locked}
                  style={{ backgroundColor: `#${color.value}` }}
                  onClick={() => commitStyle({ ...style, color: color.value })}
                />
              ))}
            </div>
          </details>
          {table ? (
            <div className="kator-cue kator-cue--header" aria-hidden="true">
              <span className="kator-cue__number">#</span>
              <span className="kator-cue__time--start">Start</span>
              <span className="kator-cue__time--end">End</span>
              <span className="kator-cue__speaker">Speaker</span>
              <span className="kator-cue__text">Text</span>
              <span className="kator-cue__speed">Speed</span>
            </div>
          ) : null}
          <datalist id={speakersId}>
            {[...colors.keys()].map((speaker) => (
              <option key={speaker} value={speaker} />
            ))}
          </datalist>
          {shown.length === 0 ? (
            <p className="kator-form-notice" role="status">
              No line has that text.
            </p>
          ) : null}
          <ol className="kator-captions__list" aria-label="Subtitles">
            {shown.map(({ cue, index }) => (
              <CueRow
                key={cue.clipId}
                cue={cue}
                index={index}
                current={cue.startMs <= playheadMs && playheadMs < cue.endMs}
                selected={selectedClipIds.includes(cue.clipId)}
                overlaps={(cues[index + 1]?.startMs ?? Number.POSITIVE_INFINITY) < cue.endMs}
                playing={playingClipId === cue.clipId}
                disabled={locked}
                color={cue.speaker ? colors.get(cue.speaker) : undefined}
                speakersId={speakersId}
                onSelect={handlers.select}
                onPlay={handlers.play}
                onChange={handlers.change}
                onRemove={handlers.remove}
              />
            ))}
          </ol>
          <p className="kator-inspector-hint">
            Enter saves and goes to the next line. Shift + Enter breaks a line. Drag subtitles on
            the timeline to retime them.
          </p>
        </>
      ) : null}
    </div>
  );
}
