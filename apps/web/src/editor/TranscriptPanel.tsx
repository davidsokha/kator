import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CueReviewEdit,
  CueReviewStatus,
  SourceTranscript,
  TranscriptReview,
  TranscriptStatus,
} from '@kator/contracts';
import {
  effectiveTranscriptCues,
  rationalTimeToSeconds,
  type OverlapResolution,
  type UnresolvedOverlap,
} from '@kator/core';
import {
  KatorRpcError,
  type SubtitleSource,
  type TranscriptSourceChoice,
  type TranscriptSummary,
} from '../agent-client.js';
import { CaptionsIcon } from '../ui/icons.js';
import { Button, EmptyState, Input, Modal, StatusBadge, ToggleButton } from '../ui/primitives.js';
import { formatClock } from './clock.js';
import { planAddTranscriptCaptions } from './edit-planning.js';
import { FileBrowser, type ListFolder } from './FileBrowser.js';
import { InspectorSection } from './InspectorSection.js';
import { planTranscriptApplication, transcriptPlacements } from './transcript-plan.js';
import type { PlannedEdit } from './edit-planning.js';
import type { WorkspaceProjectView } from './workspace-store.js';

/** The transcript calls of one open project. */
export interface TranscriptApi {
  readonly listFolder: ListFolder;
  readonly sources: (assetId: string) => Promise<readonly SubtitleSource[]>;
  readonly list: () => Promise<readonly TranscriptSummary[]>;
  readonly get: (
    transcriptId: string,
  ) => Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }>;
  readonly acquire: (
    assetId: string,
    source: TranscriptSourceChoice,
  ) => Promise<{ readonly transcript: SourceTranscript; readonly status: TranscriptStatus }>;
  readonly getReview: (
    transcriptId: string,
  ) => Promise<{ readonly review: TranscriptReview; readonly status: TranscriptStatus }>;
  readonly saveReview: (
    transcriptId: string,
    expectedVersion: number,
    edits: readonly CueReviewEdit[],
  ) => Promise<{ readonly review: TranscriptReview }>;
}

const PAGE = 100;

const ERROR_TEXT: Readonly<Record<string, string>> = {
  ASSET_NOT_FOUND: 'That video is not in the project any more.',
  SUBTITLE_FILE_UNAVAILABLE: 'That file could not be read.',
  SUBTITLE_FILE_TOO_LARGE: 'That file is too large to be a subtitle file.',
  SUBTITLE_ENCODING_UNSUPPORTED:
    'That file is not saved as UTF-8 or UTF-16 text. Save it as UTF-8 and choose it again.',
  SUBTITLE_FORMAT_UNSUPPORTED: 'Choose an .srt, .vtt or .ass file.',
  SUBTITLE_FORMAT_INVALID: 'That file does not look like a subtitle file.',
  SUBTITLE_NO_CUES: 'No subtitles were found in that file.',
  SUBTITLE_OFFSET_INVALID: 'The time shift must be a whole number of milliseconds, up to a day.',
  SUBTITLE_STREAM_NOT_FOUND: 'That track is not in the video.',
  SUBTITLE_STREAM_UNSUPPORTED:
    'That track holds pictures of text (as on a disc), which Kator cannot read.',
  SUBTITLE_EXTRACTION_FAILED: 'Kator could not read that track.',
  SUBTITLE_EXTRACTION_TIMEOUT: 'Reading that track took too long and was stopped.',
  REVIEW_TRANSCRIPT_STALE:
    'The video or subtitle file changed since this transcript was read, so it is read-only. Read it again to continue.',
  REVIEW_VERSION_CONFLICT:
    'This review changed somewhere else. It was reloaded: repeat your change.',
  REVIEW_UNSUPPORTED_VERSION: 'This review was saved by a newer version of Kator.',
  REVIEW_STORAGE_UNAVAILABLE: 'The review could not be saved on this computer.',
  REVIEW_BASE_MISMATCH: 'This review belongs to a different version of the transcript.',
  REVIEW_INVALID: 'That change could not be saved.',
  REVIEW_TRANSCRIPT_NOT_FOUND: 'That transcript is not available any more. Read it again.',
};

/** Plain-language text for a refused call, never the server's own wording or any path. */
export function describeTranscriptError(error: unknown): string {
  if (error instanceof KatorRpcError) {
    return ERROR_TEXT[error.code] ?? 'That did not work. Try again.';
  }
  return 'That did not work. Try again.';
}

const STATUS_LABEL: Readonly<Record<TranscriptStatus, string | null>> = {
  current: null,
  'asset-changed': 'Video changed',
  'asset-missing': 'Video removed',
  'source-file-changed': 'File changed',
  'source-file-missing': 'File missing',
};

function sourceName(summary: TranscriptSummary): string {
  return summary.origin.kind === 'external-file'
    ? summary.origin.sourceName
    : `Track ${String(summary.origin.streamIndex)}`;
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return [...flat].length > 28 ? `${[...flat].slice(0, 27).join('')}…` : flat;
}

function optionLabel(option: OverlapResolution, overlap: UnresolvedOverlap): string {
  if (option.kind === 'join') return 'Join them as one subtitle on two lines';
  const target = option.target === overlap.earlier.id ? overlap.earlier : overlap.later;
  const first = target === overlap.earlier;
  const quoted = `“${snippet(target.text)}”`;
  if (option.kind === 'skip') return `Leave out ${quoted}`;
  return first
    ? `Shorten ${quoted} to end at ${formatClock(overlap.later.startMs / 1000, 2)}`
    : `Start ${quoted} at ${formatClock(overlap.earlier.endMs / 1000, 2)}`;
}

// ---------------------------------------------------------------------------------------------

function ReadSubtitles({
  project,
  api,
  disabled,
  assetId,
  onAssetChange,
  onAcquired,
}: {
  readonly project: WorkspaceProjectView;
  readonly api: TranscriptApi;
  readonly disabled: boolean;
  readonly assetId: string;
  readonly onAssetChange: (assetId: string) => void;
  readonly onAcquired: (transcriptId: string) => void;
}) {
  const videos = project.media.filter((item) => item.kind !== 'image');
  const [tracks, setTracks] = useState<readonly SubtitleSource[] | null>(null);
  const [track, setTrack] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [language, setLanguage] = useState('');
  const [shift, setShift] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  useEffect(() => {
    const mine = ++request.current;
    setTracks(null);
    setTrack(null);
    if (!assetId) return;
    api.sources(assetId).then(
      (list) => {
        if (request.current !== mine) return;
        setTracks(list);
        const usable = list.filter((item) => item.supported);
        setTrack(usable.length === 1 ? usable[0]!.index : null);
      },
      () => {
        if (request.current === mine) setTracks([]);
      },
    );
  }, [api, assetId]);

  async function read(source: TranscriptSourceChoice, text: string) {
    setBusy(text);
    setError(null);
    try {
      const out = await api.acquire(assetId, source);
      setPicking(false);
      setPicked([]);
      setLanguage('');
      setShift('');
      onAcquired(out.transcript.transcriptId);
    } catch (err) {
      setError(describeTranscriptError(err));
    } finally {
      setBusy(null);
    }
  }

  const shiftMs = shift.trim() === '' ? 0 : Number(shift);
  const shiftOk = Number.isInteger(shiftMs);
  return (
    <div className="kator-transcript__group">
      {videos.length === 0 ? (
        <p className="kator-inspector-hint">Import a video first, then read its subtitles here.</p>
      ) : (
        <>
          <label className="kator-transcript__field">
            <span className="kator-section-label">For this video</span>
            <select
              className="kator-input"
              value={assetId}
              disabled={disabled || busy !== null}
              onChange={(event) => onAssetChange(event.target.value)}
            >
              {videos.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>

          <div className="kator-transcript__row">
            <Button
              size="sm"
              disabled={disabled || busy !== null || !assetId}
              onClick={() => {
                setError(null);
                setPicking(true);
              }}
            >
              <CaptionsIcon size={14} />
              Subtitle file…
            </Button>
          </div>

          <fieldset className="kator-transcript__tracks" disabled={disabled || busy !== null}>
            <legend className="kator-section-label">Tracks inside the video</legend>
            {tracks === null ? (
              <p className="kator-inspector-hint" role="status">
                Looking for subtitle tracks…
              </p>
            ) : tracks.length === 0 ? (
              <p className="kator-inspector-hint">This video has no subtitle tracks.</p>
            ) : (
              tracks.map((item) => (
                <label key={item.index} className="kator-transcript__track">
                  <input
                    type="radio"
                    name="subtitle-track"
                    checked={track === item.index}
                    disabled={!item.supported}
                    onChange={() => setTrack(item.index)}
                  />
                  <span>
                    Track {item.index}
                    {item.language ? ` · ${item.language}` : ''}
                    {item.default ? ' · default' : ''}
                    {item.forced ? ' · forced' : ''}
                  </span>
                  {!item.supported ? (
                    <span className="kator-muted">
                      {item.class === 'bitmap' ? 'Pictures of text' : 'Not supported'}
                    </span>
                  ) : null}
                </label>
              ))
            )}
            {tracks && tracks.length > 0 ? (
              <Button
                size="sm"
                disabled={track === null}
                onClick={() => void read({ kind: 'embedded', streamIndex: track! }, 'track')}
              >
                Read this track
              </Button>
            ) : null}
          </fieldset>
        </>
      )}
      {busy ? (
        <p className="kator-inspector-hint" role="status">
          Reading subtitles…
        </p>
      ) : null}
      {error && !picking ? (
        <p className="kator-form-error" role="alert">
          {error}
        </p>
      ) : null}

      <Modal
        open={picking}
        onClose={() => {
          if (busy === null) setPicking(false);
        }}
        title="Choose a subtitle file"
        description="Kator reads the file and never changes it. The video's own picture is not touched."
        size="lg"
        className="kator-browser-dialog kator-import-dialog"
        footer={
          <>
            <span className="kator-modal__spacer" role="status">
              {busy ? 'Reading…' : ''}
            </span>
            <Button
              variant="primary"
              disabled={busy !== null || picked.length === 0 || !shiftOk}
              onClick={() =>
                void read(
                  {
                    kind: 'external-file',
                    path: picked[0]!,
                    language: language.trim() || undefined,
                    offsetMs: shiftMs || undefined,
                  },
                  'file',
                )
              }
            >
              Read subtitles
            </Button>
          </>
        }
      >
        <FileBrowser
          listFolder={api.listFolder}
          mode="subtitle"
          selected={picked}
          onSelectedChange={setPicked}
          disabled={busy !== null}
        />
        <div className="kator-transcript__options">
          <label className="kator-transcript__field">
            <span className="kator-section-label">Language (optional)</span>
            <Input
              ariaLabel="Language"
              placeholder="zh, en, km…"
              value={language}
              onValueChange={setLanguage}
              disabled={busy !== null}
            />
          </label>
          <label className="kator-transcript__field">
            <span className="kator-section-label">Shift times by (milliseconds)</span>
            <Input
              ariaLabel="Shift times by milliseconds"
              placeholder="0"
              value={shift}
              onValueChange={setShift}
              disabled={busy !== null}
            />
          </label>
        </div>
        {!shiftOk ? (
          <p className="kator-form-error" role="alert">
            {ERROR_TEXT['SUBTITLE_OFFSET_INVALID']}
          </p>
        ) : null}
        {error ? (
          <p className="kator-form-error" role="alert">
            {error}
          </p>
        ) : null}
      </Modal>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

type Filter = 'all' | 'todo' | 'skipped';

function CueRow({
  cueId,
  start,
  end,
  acquired,
  text,
  status,
  edited,
  tag,
  readOnly,
  onText,
  onStatus,
  onReset,
}: {
  readonly cueId: string;
  readonly start: number;
  readonly end: number;
  readonly acquired: string;
  readonly text: string;
  readonly status: CueReviewStatus;
  readonly edited: boolean;
  readonly tag: string | null;
  readonly readOnly: boolean;
  readonly onText: (cueId: string, text: string) => void;
  readonly onStatus: (cueId: string, status: CueReviewStatus) => void;
  readonly onReset: (cueId: string) => void;
}) {
  const language = tag ?? undefined;
  return (
    <li className="kator-transcript__cue" data-status={status}>
      <div className="kator-transcript__cue-head">
        <span className="kator-num kator-muted">
          {formatClock(start, 2)} – {formatClock(end, 2)}
        </span>
        {status !== 'unreviewed' ? (
          <StatusBadge
            tone={status === 'reviewed' ? 'success' : 'neutral'}
            label={status === 'reviewed' ? 'Reviewed' : 'Skipped'}
          />
        ) : null}
      </div>
      {edited ? (
        <p className="kator-transcript__original kator-muted" lang={language}>
          <span className="kator-section-label">As read</span> {acquired}
        </p>
      ) : null}
      <textarea
        key={`${cueId}:${text}`}
        className="kator-input kator-transcript__text"
        aria-label={`Text at ${formatClock(start, 2)}`}
        defaultValue={text}
        rows={Math.min(4, Math.max(1, text.split('\n').length))}
        disabled={readOnly}
        lang={edited ? undefined : language}
        onBlur={(event) => {
          if (event.target.value !== text) onText(cueId, event.target.value);
        }}
      />
      <div className="kator-transcript__cue-actions">
        <ToggleButton
          size="sm"
          variant="ghost"
          pressed={status === 'reviewed'}
          disabled={readOnly}
          onPressedChange={(on) => onStatus(cueId, on ? 'reviewed' : 'unreviewed')}
        >
          Reviewed
        </ToggleButton>
        <ToggleButton
          size="sm"
          variant="ghost"
          pressed={status === 'rejected'}
          disabled={readOnly}
          onPressedChange={(on) => onStatus(cueId, on ? 'rejected' : 'unreviewed')}
        >
          Skip
        </ToggleButton>
        {edited || status !== 'unreviewed' ? (
          <Button size="sm" variant="ghost" disabled={readOnly} onClick={() => onReset(cueId)}>
            Reset
          </Button>
        ) : null}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------

export interface TranscriptPanelProps {
  readonly project: WorkspaceProjectView;
  readonly api: TranscriptApi;
  /** True while the project cannot be edited, for example during an agent run. */
  readonly disabled: boolean;
  readonly onSubmitEdit: (plan: PlannedEdit) => Promise<unknown>;
}

/**
 * Read a subtitle file or track into a source transcript, review it, and add chosen lines to the
 * subtitles. Reading and reviewing never change the project; adding is one ordinary subtitle edit.
 */
export function TranscriptPanel({ project, api, disabled, onSubmitEdit }: TranscriptPanelProps) {
  const firstVideo = project.media.find((item) => item.kind === 'video') ?? project.media[0];
  const [assetId, setAssetId] = useState(firstVideo?.id ?? '');
  const [list, setList] = useState<readonly TranscriptSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    readonly transcript: SourceTranscript;
    readonly status: TranscriptStatus;
    readonly review: TranscriptReview;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [shown, setShown] = useState(PAGE);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [resolutions, setResolutions] = useState<Readonly<Record<string, OverlapResolution>>>({});
  const [applyNotice, setApplyNotice] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const saving = useRef(false);
  const loadRequest = useRef(0);

  const refreshList = useCallback(async () => {
    try {
      setList(await api.list());
      setListError(null);
    } catch (err) {
      setListError(describeTranscriptError(err));
    }
  }, [api]);
  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const load = useCallback(
    async (transcriptId: string) => {
      const mine = ++loadRequest.current;
      setLoadError(null);
      try {
        const [one, reviewed] = await Promise.all([
          api.get(transcriptId),
          api.getReview(transcriptId),
        ]);
        if (loadRequest.current !== mine) return;
        setLoaded({ transcript: one.transcript, status: one.status, review: reviewed.review });
      } catch (err) {
        if (loadRequest.current !== mine) return;
        setLoaded(null);
        setLoadError(describeTranscriptError(err));
      }
    },
    [api],
  );
  useEffect(() => {
    setShown(PAGE);
    setFilter('all');
    setResolutions({});
    setChosen(new Set());
    setApplyNotice(null);
    setNotice(null);
    if (selectedId) void load(selectedId);
    else setLoaded(null);
  }, [selectedId, load]);

  const transcript = loaded?.transcript ?? null;
  const status: TranscriptStatus = loaded?.status ?? 'current';
  const readOnly = disabled || status !== 'current';

  const effective = useMemo(
    () => (transcript ? effectiveTranscriptCues(transcript, loaded?.review ?? null) : []),
    [transcript, loaded?.review],
  );

  async function save(edits: readonly CueReviewEdit[]) {
    if (!transcript || !loaded || saving.current) return;
    saving.current = true;
    setNotice(null);
    try {
      const out = await api.saveReview(transcript.transcriptId, loaded.review.version, edits);
      setLoaded({ ...loaded, review: out.review });
    } catch (err) {
      setNotice(describeTranscriptError(err));
      // A conflict or a changed source: show what is stored now.
      void load(transcript.transcriptId);
    } finally {
      saving.current = false;
    }
  }

  const acquiredText = useMemo(
    () => new Map(transcript?.cues.map((cue) => [cue.cueId, cue.text]) ?? []),
    [transcript],
  );
  const onText = useCallback(
    (cueId: string, text: string) =>
      // Back to exactly what was read is a reset, not an edit.
      void save([{ cueId, text: text === acquiredText.get(cueId) ? null : text }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [acquiredText, loaded, transcript],
  );
  const onStatus = useCallback(
    (cueId: string, next: CueReviewStatus) => void save([{ cueId, status: next }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaded, transcript],
  );
  const onReset = useCallback(
    (cueId: string) =>
      void save([{ cueId, text: null, speaker: null, status: 'unreviewed', note: null }]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loaded, transcript],
  );

  const counts = useMemo(() => {
    const total = effective.length;
    const reviewed = effective.filter((item) => item.status === 'reviewed').length;
    const skipped = effective.filter((item) => item.status === 'rejected').length;
    return { total, reviewed, skipped, todo: total - reviewed - skipped };
  }, [effective]);
  const rows = useMemo(
    () =>
      effective.filter((item) =>
        filter === 'all'
          ? true
          : filter === 'todo'
            ? item.status === 'unreviewed'
            : item.status === 'rejected',
      ),
    [effective, filter],
  );

  // ---- adding to the subtitles ------------------------------------------------------------

  const placements = useMemo(
    () => (transcript ? transcriptPlacements(project, transcript.asset.assetId) : []),
    [project, transcript],
  );
  const chosenClips = useMemo(
    () => (placements.length === 1 ? new Set([placements[0]!.clipId]) : chosen),
    [placements, chosen],
  );
  const application = useMemo(
    () =>
      transcript && placements.length > 0
        ? planTranscriptApplication({
            project,
            transcriptId: transcript.transcriptId,
            assetId: transcript.asset.assetId,
            effective,
            chosenClipIds: chosenClips,
            resolutions,
          })
        : null,
    [project, transcript, placements, effective, chosenClips, resolutions],
  );
  const track = project.tracks.find((item) => item.kind === 'captions');
  const addCount = application?.result.added.length ?? 0;
  const blockedBy = application
    ? application.result.unresolved.length > 0
      ? `${String(application.result.unresolved.length)} overlap${application.result.unresolved.length === 1 ? '' : 's'} to decide`
      : application.result.tooMany
        ? 'More than 1000 subtitles'
        : application.result.rejected.length > 0
          ? 'A choice could not be applied'
          : null
    : null;

  async function add() {
    if (!application?.result.cues) return;
    const plan = planAddTranscriptCaptions(project, application.result.cues, addCount);
    if (!plan.ok) {
      setApplyNotice(plan.reason);
      return;
    }
    setApplying(true);
    setApplyNotice(null);
    try {
      await onSubmitEdit(plan);
      const decided = application.result.resolutions.length;
      setApplyNotice(
        `Added ${String(addCount)} ${addCount === 1 ? 'subtitle' : 'subtitles'}${decided ? `, deciding ${String(decided)} ${decided === 1 ? 'overlap' : 'overlaps'}` : ''}. Undo takes them back.`,
      );
      setResolutions({});
    } catch (err) {
      setApplyNotice(err instanceof Error ? err.message.replace(/^[A-Z_]+:\s*/, '') : String(err));
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="kator-transcript">
      <InspectorSection title="Read subtitles">
        <ReadSubtitles
          project={project}
          api={api}
          disabled={disabled}
          assetId={assetId}
          onAssetChange={setAssetId}
          onAcquired={(transcriptId) => {
            void refreshList();
            if (transcriptId === selectedId) void load(transcriptId);
            else setSelectedId(transcriptId);
          }}
        />
      </InspectorSection>

      <InspectorSection title="Transcripts">
        {listError ? (
          <p className="kator-form-error" role="alert">
            {listError}
          </p>
        ) : null}
        {list && list.length === 0 ? (
          <EmptyState
            title="No transcripts yet"
            description="Read a subtitle file or a track from a video. The original text is kept as read."
          />
        ) : null}
        {list && list.length > 0 ? (
          <ul className="kator-transcript__list" aria-label="Transcripts">
            {list.map((item) => {
              const label = STATUS_LABEL[item.status];
              const media = project.media.find((entry) => entry.id === item.assetId);
              return (
                <li key={item.transcriptId}>
                  <button
                    type="button"
                    className="kator-transcript__item"
                    aria-pressed={selectedId === item.transcriptId}
                    onClick={() => setSelectedId(item.transcriptId)}
                  >
                    <span className="kator-transcript__item-name">{sourceName(item)}</span>
                    <span className="kator-muted">
                      {media?.name ?? 'Removed video'} · {String(item.cueCount)} lines
                      {item.language.tag ? ` · ${item.language.tag}` : ''}
                    </span>
                    {label ? <StatusBadge tone="warning" label={label} /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </InspectorSection>

      {loadError ? (
        <p className="kator-form-error" role="alert">
          {loadError}
        </p>
      ) : null}

      {transcript ? (
        <>
          <InspectorSection title="Review">
            {status !== 'current' ? (
              <p className="kator-form-notice" role="status">
                {status === 'asset-changed' || status === 'asset-missing'
                  ? 'The video changed or was removed since this was read. '
                  : 'The subtitle file changed or moved since this was read. '}
                Your review is kept, but nothing more can be changed or added until you read it
                again.
              </p>
            ) : null}
            <p className="kator-inspector-hint" role="status">
              {counts.reviewed} of {counts.total} reviewed
              {counts.skipped ? ` · ${String(counts.skipped)} skipped` : ''}
            </p>
            <div className="kator-script-bar" role="group" aria-label="Show lines">
              {(
                [
                  ['all', `All ${String(counts.total)}`],
                  ['todo', `${String(counts.todo)} to review`],
                  ['skipped', `${String(counts.skipped)} skipped`],
                ] as const
              ).map(([id, label]) => (
                <ToggleButton
                  key={id}
                  variant="ghost"
                  pressed={filter === id}
                  onPressedChange={() => {
                    setFilter(id);
                    setShown(PAGE);
                  }}
                >
                  <span>{label}</span>
                </ToggleButton>
              ))}
            </div>
            {notice ? (
              <p className="kator-form-error" role="alert">
                {notice}
              </p>
            ) : null}
            <ul className="kator-transcript__cues" aria-label="Transcript lines">
              {rows.slice(0, shown).map((item) => (
                <CueRow
                  key={item.cue.cueId}
                  cueId={item.cue.cueId}
                  start={rationalTimeToSeconds(item.cue.start)}
                  end={rationalTimeToSeconds(item.cue.end)}
                  acquired={acquiredText.get(item.cue.cueId) ?? ''}
                  text={item.cue.text}
                  status={item.status}
                  edited={item.edited}
                  tag={transcript.language.tag}
                  readOnly={readOnly}
                  onText={onText}
                  onStatus={onStatus}
                  onReset={onReset}
                />
              ))}
            </ul>
            {rows.length > shown ? (
              <Button size="sm" variant="ghost" onClick={() => setShown(shown + PAGE)}>
                Show {Math.min(PAGE, rows.length - shown)} more of {rows.length - shown}
              </Button>
            ) : null}
            {rows.length === 0 ? <p className="kator-inspector-hint">Nothing here.</p> : null}
          </InspectorSection>

          <InspectorSection title="Add to subtitles">
            {status !== 'current' ? (
              <p className="kator-inspector-hint">Read the transcript again to add its lines.</p>
            ) : placements.length === 0 ? (
              <p className="kator-inspector-hint">
                Put this video on the timeline to add its lines as subtitles. Lines map to where the
                video plays.
              </p>
            ) : (
              <>
                {placements.length > 1 ? (
                  <fieldset className="kator-transcript__tracks">
                    <legend className="kator-section-label">Where it plays</legend>
                    {placements.map((placement) => (
                      <label key={placement.clipId} className="kator-transcript__track">
                        <input
                          type="checkbox"
                          checked={chosen.has(placement.clipId)}
                          onChange={(event) => {
                            const next = new Set(chosen);
                            if (event.target.checked) next.add(placement.clipId);
                            else next.delete(placement.clipId);
                            setChosen(next);
                          }}
                        />
                        <span>
                          {placement.label} · from {formatClock(placement.startSeconds, 1)}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                {application ? (
                  <>
                    <p className="kator-inspector-hint" role="status">
                      {addCount} {addCount === 1 ? 'subtitle' : 'subtitles'} would be added
                      {application.skipped.some((item) => item.reason === 'outside-clips')
                        ? ` · ${String(application.skipped.filter((item) => item.reason === 'outside-clips').length)} fall outside the part of the video you use`
                        : ''}
                      {application.skipped.some((item) => item.reason === 'already-applied')
                        ? ` · ${String(application.skipped.filter((item) => item.reason === 'already-applied').length)} already added`
                        : ''}
                      {application.unreviewed
                        ? ` · ${String(application.unreviewed)} not reviewed yet`
                        : ''}
                      {application.rejected
                        ? ` · ${String(application.rejected)} skipped in review`
                        : ''}
                    </p>
                    {application.unreviewed > 0 ? (
                      <p className="kator-inspector-hint">
                        Only lines marked Reviewed are added. Check a line, then press Reviewed.
                      </p>
                    ) : null}
                    {application.candidates.some((item) => item.notes.length > 0) ? (
                      <p className="kator-inspector-hint">
                        Times are rounded outward to whole frames. Some lines were cut to the clip's
                        edges or lengthened to 0.1 s.
                      </p>
                    ) : null}
                    {application.leftOut.length > 0 ? (
                      <div className="kator-form-notice" role="status">
                        <p>
                          {application.leftOut.length}{' '}
                          {application.leftOut.length === 1 ? 'line is' : 'lines are'} left out
                          because the subtitle font cannot draw{' '}
                          {application.leftOut.length === 1 ? 'its' : 'their'} text (for example
                          Chinese) or it cannot be used as it is. Write the text in the review above
                          to include {application.leftOut.length === 1 ? 'it' : 'them'}.
                        </p>
                      </div>
                    ) : null}
                    {application.result.unresolved.map((overlap) => (
                      <fieldset key={overlap.key} className="kator-transcript__overlap">
                        <legend className="kator-section-label">Two lines overlap</legend>
                        <p className="kator-inspector-hint">
                          <span className="kator-num">
                            {formatClock(overlap.earlier.startMs / 1000, 2)}
                          </span>{' '}
                          “{snippet(overlap.earlier.text)}”
                          {overlap.earlier.isNew ? '' : ' (already in your subtitles)'}
                          <br />
                          <span className="kator-num">
                            {formatClock(overlap.later.startMs / 1000, 2)}
                          </span>{' '}
                          “{snippet(overlap.later.text)}”
                          {overlap.later.isNew ? '' : ' (already in your subtitles)'}
                        </p>
                        <select
                          className="kator-input"
                          aria-label={`How to resolve the overlap at ${formatClock(overlap.later.startMs / 1000, 2)}`}
                          value={
                            resolutions[overlap.key] ? JSON.stringify(resolutions[overlap.key]) : ''
                          }
                          onChange={(event) => {
                            const next = { ...resolutions };
                            if (event.target.value === '') delete next[overlap.key];
                            else
                              next[overlap.key] = JSON.parse(
                                event.target.value,
                              ) as OverlapResolution;
                            setResolutions(next);
                          }}
                        >
                          <option value="">Choose what to do…</option>
                          {overlap.options.map((option) => (
                            <option key={JSON.stringify(option)} value={JSON.stringify(option)}>
                              {optionLabel(option, overlap)}
                            </option>
                          ))}
                        </select>
                      </fieldset>
                    ))}
                    {application.result.rejected.length > 0 ? (
                      <p className="kator-form-error" role="alert">
                        That choice cannot be used here: it would leave a subtitle under 0.1 s or
                        too long. Choose another.
                      </p>
                    ) : null}
                    {application.result.tooMany ? (
                      <p className="kator-form-error" role="alert">
                        A subtitle track holds at most 1000 subtitles. Skip some lines in the review
                        first.
                      </p>
                    ) : null}
                    {track?.locked ? (
                      <p className="kator-inspector-hint">Unlock the subtitle track first.</p>
                    ) : null}
                    <div className="kator-transcript__row">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={
                          disabled ||
                          applying ||
                          Boolean(track?.locked) ||
                          addCount === 0 ||
                          blockedBy !== null
                        }
                        onClick={() => void add()}
                      >
                        {addCount === 0
                          ? 'Add to subtitles'
                          : `Add ${String(addCount)} ${addCount === 1 ? 'subtitle' : 'subtitles'}`}
                      </Button>
                      {blockedBy ? <span className="kator-muted">{blockedBy}</span> : null}
                    </div>
                  </>
                ) : null}
              </>
            )}
            {applyNotice ? (
              <p className="kator-form-notice" role="status">
                {applyNotice}
              </p>
            ) : null}
          </InspectorSection>
        </>
      ) : null}
    </div>
  );
}
