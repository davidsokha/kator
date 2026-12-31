import type {
  CaptionCue,
  CueReviewStatus,
  RationalTime,
  SourceTranscript,
  TranscriptReview,
} from '@kator/contracts';
import {
  MAX_SPEAKER_CHARS,
  MAX_TIMELINE_MS,
  MIN_CAPTION_MS,
  captionTextProblem,
  firstUndrawableCaptionChar,
  normalizeCaptionText,
  normalizeSpeaker,
} from './captions.js';

/**
 * Planning for applying a source transcript to the caption track (ADR-M1-01, M1-E).
 *
 * Everything here is pure and exact. A cue is mapped through each clip that places its asset,
 * converted to whole frames of the project timebase once, then to the whole milliseconds a caption
 * holds. Overlaps are never shortened on their own: each one is listed, and the plan stays blocked
 * until a person has chosen how to resolve it. Existing captions are never changed or removed.
 */

export interface ApplyCue {
  readonly cueId: string;
  readonly start: RationalTime;
  readonly end: RationalTime;
  readonly text: string;
  readonly speaker: string | null;
}

/** A clip that places the transcript's asset on the timeline. */
export interface ApplyPlacement {
  readonly clipId: string;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
  readonly at: RationalTime;
  /** Playback speed of the clip; absent at normal speed. */
  readonly speed?: number | undefined;
}

export interface ApplyTimebase {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export type CandidateNote = 'clipped-start' | 'clipped-end' | 'extended-to-minimum';

export type CandidateProblemCode =
  'text-empty' | 'text-undrawable' | 'text-invalid' | 'speaker-too-long' | 'outside-timeline';

export interface CandidateProblem {
  readonly code: CandidateProblemCode;
  /** The offending character for `text-undrawable`, otherwise null. */
  readonly detail: string | null;
}

export interface ApplyCandidate {
  /** `<cueId>@<clipId>`; one candidate per clip a cue lands on. */
  readonly candidateId: string;
  /** The caption clip id the candidate would get; stable, so applying twice is detected. */
  readonly captionId: string;
  readonly cueId: string;
  readonly clipId: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speaker: string | null;
  readonly notes: readonly CandidateNote[];
  readonly problem: CandidateProblem | null;
}

export type SkipReason = 'outside-clips' | 'already-applied';

export interface SkippedCue {
  readonly cueId: string;
  readonly clipId: string | null;
  readonly reason: SkipReason;
}

export interface TranscriptApplyCandidates {
  readonly candidates: readonly ApplyCandidate[];
  readonly skipped: readonly SkippedCue[];
}

/** A cue as the person last left it: the review's text and speaker over the acquired ones. */
export interface EffectiveCue {
  readonly cue: ApplyCue;
  readonly status: CueReviewStatus;
  readonly note: string | null;
  /** True when the review changed the text or speaker. */
  readonly edited: boolean;
}

export function effectiveTranscriptCues(
  transcript: Pick<SourceTranscript, 'cues'>,
  review: Pick<TranscriptReview, 'cues'> | null,
): EffectiveCue[] {
  return transcript.cues.map((cue) => {
    const entry = review?.cues[cue.cueId];
    const text = entry?.text ?? cue.text;
    const speaker = entry && entry.speaker !== undefined ? entry.speaker : cue.speaker;
    return {
      cue: { cueId: cue.cueId, start: cue.start, end: cue.end, text, speaker },
      status: entry?.status ?? 'unreviewed',
      note: entry?.note ?? null,
      edited: text !== cue.text || speaker !== cue.speaker,
    };
  });
}

/** Which lines may become subtitles, and how many were left out or not reviewed. */
export interface TranscriptEligibility {
  /** Acquired or reviewed lines, excluding lines the person explicitly skipped. */
  readonly eligible: readonly EffectiveCue[];
  /** Not reviewed yet: still eligible, counted only to show that review is optional. */
  readonly unreviewed: number;
  /** Skipped by the person in review. */
  readonly rejected: number;
}

/**
 * Review is optional (owner decision 2026-12-16): acquired lines are eligible as they are, and
 * only lines the person explicitly marked rejected are left out. A source that is no longer
 * current is the caller's check (nothing from it may be added).
 */
export function transcriptEligibility(effective: readonly EffectiveCue[]): TranscriptEligibility {
  const eligible = effective.filter((item) => item.status !== 'rejected');
  const unreviewed = eligible.filter((item) => item.status === 'unreviewed').length;
  const rejected = effective.length - eligible.length;
  return { eligible, unreviewed, rejected };
}

// ---------------------------------------------------------------------------------------------
// Exact time

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y > 0n) [x, y] = [y, x % y];
  return x;
}

function floorDiv(a: bigint, b: bigint): bigint {
  const quotient = a / b;
  return a % b !== 0n && a < 0n !== b < 0n ? quotient - 1n : quotient;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return -floorDiv(-a, b);
}

/** A time as the exact fraction of a second `n / d`, with `d > 0`. */
interface Seconds {
  readonly n: bigint;
  readonly d: bigint;
}

function secondsOf(time: RationalTime): Seconds {
  return {
    n: BigInt(time.ticks) * BigInt(time.rateDenominator),
    d: BigInt(time.rateNumerator),
  };
}

function addSeconds(a: Seconds, b: Seconds): Seconds {
  const d = a.d * b.d;
  const n = a.n * b.d + b.n * a.d;
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}

function subSeconds(a: Seconds, b: Seconds): Seconds {
  return addSeconds(a, { n: -b.n, d: b.d });
}

/** Source time into timeline time. Speeds are saved with at most six decimals. */
function atSpeed(time: Seconds, speed: number): Seconds {
  if (speed === 1) return time;
  const n = time.n * 1_000_000n;
  const d = time.d * BigInt(Math.round(speed * 1_000_000));
  const g = gcd(n < 0n ? -n : n, d) || 1n;
  return { n: n / g, d: d / g };
}

function compareSeconds(a: Seconds, b: Seconds): number {
  const left = a.n * b.d;
  const right = b.n * a.d;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Whole frames of `timebase` at an exact time: `time * rate`, rounded down or up. */
function framesOf(time: Seconds, timebase: ApplyTimebase, mode: 'floor' | 'ceil'): bigint {
  const n = time.n * BigInt(timebase.rateNumerator);
  const d = time.d * BigInt(timebase.rateDenominator);
  return mode === 'floor' ? floorDiv(n, d) : ceilDiv(n, d);
}

/**
 * Whole milliseconds of the start of frame `frame`, rounded down. The caption renderer shows a
 * caption from the first frame whose time is at or after its start and until the frame its end
 * reaches, using the next whole frame at or after each millisecond value (`ceil(ms * fps / 1000)`).
 * Rounding down therefore lands every cue boundary exactly on the intended frame, never one
 * frame late or early.
 */
export function frameStartMs(frame: number, timebase: ApplyTimebase): number {
  return Number(
    floorDiv(
      BigInt(frame) * 1000n * BigInt(timebase.rateDenominator),
      BigInt(timebase.rateNumerator),
    ),
  );
}

/** The renderer's own frame for a millisecond value, for tests and previews. */
export function frameOfMs(ms: number, timebase: ApplyTimebase): number {
  return Number(
    ceilDiv(BigInt(ms) * BigInt(timebase.rateNumerator), 1000n * BigInt(timebase.rateDenominator)),
  );
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Caption clip id for a cue on a clip: stable across plans, distinct across transcripts. */
export function transcriptCaptionId(transcriptId: string, cueId: string, clipId: string): string {
  const transcript = transcriptId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10);
  const cue = cueId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return `tx${transcript}-${cue}-${fnv1a(clipId).slice(0, 6)}`.slice(0, 64);
}

// ---------------------------------------------------------------------------------------------
// Candidates

function problemFor(text: string, speaker: string | null, startMs: number, endMs: number) {
  if (endMs > MAX_TIMELINE_MS) return { code: 'outside-timeline', detail: null } as const;
  if (normalizeCaptionText(text) === '') return { code: 'text-empty', detail: null } as const;
  const undrawable = firstUndrawableCaptionChar(normalizeCaptionText(text));
  if (undrawable !== null) return { code: 'text-undrawable', detail: undrawable } as const;
  if (captionTextProblem(text) !== null) return { code: 'text-invalid', detail: null } as const;
  if (speaker !== null) {
    const name = normalizeSpeaker(speaker);
    if (name && [...name].length > MAX_SPEAKER_CHARS) {
      return { code: 'speaker-too-long', detail: null } as const;
    }
  }
  return null;
}

/**
 * Every place each cue would land. A cue that spans several clips, or an asset used by several
 * clips, gives one candidate per clip; the person chooses which to include. A cue is clipped to the
 * clip's source range (with a note), and a cue outside every clip is reported, not dropped silently.
 */
export function planTranscriptCandidates(input: {
  readonly transcriptId: string;
  readonly cues: readonly ApplyCue[];
  readonly placements: readonly ApplyPlacement[];
  readonly timebase: ApplyTimebase;
  readonly existingCaptionIds?: ReadonlySet<string>;
}): TranscriptApplyCandidates {
  const { timebase } = input;
  const existing = input.existingCaptionIds ?? new Set<string>();
  const candidates: ApplyCandidate[] = [];
  const skipped: SkippedCue[] = [];
  const ordered = [...input.cues].sort((a, b) => {
    const byStart = compareSeconds(secondsOf(a.start), secondsOf(b.start));
    if (byStart !== 0) return byStart;
    return compareSeconds(secondsOf(a.end), secondsOf(b.end));
  });
  for (const cue of ordered) {
    const cueStart = secondsOf(cue.start);
    const cueEnd = secondsOf(cue.end);
    let landed = false;
    for (const placement of input.placements) {
      const clipIn = secondsOf(placement.sourceIn);
      const clipOut = secondsOf(placement.sourceOut);
      const from = compareSeconds(cueStart, clipIn) < 0 ? clipIn : cueStart;
      const to = compareSeconds(cueEnd, clipOut) > 0 ? clipOut : cueEnd;
      if (compareSeconds(from, to) >= 0) continue;
      landed = true;
      const captionId = transcriptCaptionId(input.transcriptId, cue.cueId, placement.clipId);
      if (existing.has(captionId)) {
        skipped.push({ cueId: cue.cueId, clipId: placement.clipId, reason: 'already-applied' });
        continue;
      }
      const at = secondsOf(placement.at);
      const speed = placement.speed ?? 1;
      const compStart = addSeconds(at, atSpeed(subSeconds(from, clipIn), speed));
      const compEnd = addSeconds(at, atSpeed(subSeconds(to, clipIn), speed));
      const notes: CandidateNote[] = [];
      if (from !== cueStart) notes.push('clipped-start');
      if (to !== cueEnd) notes.push('clipped-end');
      // Start rounds down and end rounds up, so the caption always covers the spoken span.
      const startFrame = Number(framesOf(compStart, timebase, 'floor'));
      let endFrame = Math.max(Number(framesOf(compEnd, timebase, 'ceil')), startFrame + 1);
      const startMs = frameStartMs(startFrame, timebase);
      let endMs = frameStartMs(endFrame, timebase);
      // The caption track holds nothing shorter than its minimum.
      while (endMs - startMs < MIN_CAPTION_MS && endFrame < startFrame + 100_000) {
        endFrame += 1;
        endMs = frameStartMs(endFrame, timebase);
        if (!notes.includes('extended-to-minimum')) notes.push('extended-to-minimum');
      }
      candidates.push({
        candidateId: `${cue.cueId}@${placement.clipId}`,
        captionId,
        cueId: cue.cueId,
        clipId: placement.clipId,
        startFrame,
        endFrame,
        startMs,
        endMs,
        text: cue.text,
        speaker: cue.speaker,
        notes,
        problem: problemFor(cue.text, cue.speaker, startMs, endMs),
      });
    }
    if (!landed) skipped.push({ cueId: cue.cueId, clipId: null, reason: 'outside-clips' });
  }
  return { candidates, skipped };
}

// ---------------------------------------------------------------------------------------------
// Overlaps

/** What a person decided for one overlapping pair. Existing captions are never targets. */
export type OverlapResolution =
  | { readonly kind: 'trim'; readonly target: string }
  | { readonly kind: 'skip'; readonly target: string }
  | { readonly kind: 'join' };

export interface OverlapParty {
  /** Candidate id for new captions, caption id for ones already on the track. */
  readonly id: string;
  readonly isNew: boolean;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface UnresolvedOverlap {
  /** `<earlier id>|<later id>`; the key a resolution is given under. */
  readonly key: string;
  readonly earlier: OverlapParty;
  readonly later: OverlapParty;
  /** Options that would be accepted for this pair. */
  readonly options: readonly OverlapResolution[];
}

export interface AppliedResolution {
  readonly key: string;
  readonly resolution: OverlapResolution;
  /** True when Kator chose this automatically because automatic timing fit was enabled. */
  readonly automatic?: boolean;
  /** Derived in-memory overlap duration (ms) measured right before a trim; never persisted. */
  readonly overlapMs?: number;
}

export interface TranscriptApplyResult {
  /** Existing captions plus the new ones, ordered by start; present only when nothing is blocked. */
  readonly cues: readonly CaptionCue[] | null;
  readonly added: readonly string[];
  readonly unresolved: readonly UnresolvedOverlap[];
  /** Included candidates with a problem; they block until excluded. */
  readonly problems: readonly ApplyCandidate[];
  readonly resolutions: readonly AppliedResolution[];
  /** Resolutions that were given but could not be applied, with why. */
  readonly rejected: readonly { readonly key: string; readonly reason: string }[];
  readonly tooMany: boolean;
}

interface Working {
  id: string;
  isNew: boolean;
  startMs: number;
  endMs: number;
  text: string;
  originalText?: string | undefined;
  translatedText?: string | undefined;
  speaker: string | null;
  captionId: string;
  order: number;
}

export const MAX_APPLIED_CAPTIONS = 1000;

function pairKey(earlier: Working, later: Working): string {
  return `${earlier.id}|${later.id}`;
}

function optionsFor(earlier: Working, later: Working): OverlapResolution[] {
  const options: OverlapResolution[] = [];
  for (const party of [earlier, later]) {
    if (!party.isNew) continue;
    options.push({ kind: 'trim', target: party.id }, { kind: 'skip', target: party.id });
  }
  if (earlier.isNew && later.isNew) options.push({ kind: 'join' });
  return options;
}

function sameResolution(a: OverlapResolution, b: OverlapResolution): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === 'join' || (b.kind !== 'join' && a.target === b.target);
}

function ordered(items: readonly Working[]): Working[] {
  return [...items].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.order - b.order);
}

function firstOverlap(items: readonly Working[]): [Working, Working] | null {
  const sorted = ordered(items);
  for (let i = 0; i < sorted.length; i += 1) {
    const current = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j += 1) {
      const next = sorted[j]!;
      if (next.startMs >= current.endMs) break;
      // Two existing captions overlapping is the person's own state, not ours to resolve.
      if (current.isNew || next.isNew) return [current, next];
    }
  }
  return null;
}

function party(item: Working): OverlapParty {
  return {
    id: item.id,
    isNew: item.isNew,
    startMs: item.startMs,
    endMs: item.endMs,
    text: item.text,
  };
}

function autoResolutionFor(
  earlier: Working,
  later: Working,
  options: readonly OverlapResolution[],
): OverlapResolution | null {
  const trims = options.filter((option) => option.kind === 'trim');
  for (const trim of [
    ...trims.filter((option) => option.target === earlier.id),
    ...trims.filter((option) => option.target === later.id),
  ]) {
    if (trim.kind !== 'trim') continue;
    const valid =
      trim.target === earlier.id
        ? later.startMs - earlier.startMs >= MIN_CAPTION_MS &&
          later.endMs - later.startMs >= MIN_CAPTION_MS
        : later.endMs - earlier.endMs >= MIN_CAPTION_MS &&
          earlier.endMs - earlier.startMs >= MIN_CAPTION_MS;
    if (valid) return trim;
  }
  const skipEarlier = options.find(
    (option) => option.kind === 'skip' && option.target === earlier.id,
  );
  const skipLater = options.find((option) => option.kind === 'skip' && option.target === later.id);
  if (skipEarlier && skipLater) {
    const earlierDuration = earlier.endMs - earlier.startMs;
    const laterDuration = later.endMs - later.startMs;
    return earlierDuration >= laterDuration ? skipLater : skipEarlier;
  }
  return skipLater ?? skipEarlier ?? options.find((option) => option.kind === 'join') ?? null;
}

/**
 * Builds the caption list for the chosen candidates, or says exactly what blocks it. Existing
 * captions are never changed. With `autoFitNewOverlaps`, new lines are fitted deterministically
 * (trim earlier, else trim later, else keep the longer usable line) instead of blocking on every
 * overlapping pair; an explicit resolution still takes precedence.
 */
export function resolveTranscriptApply(input: {
  readonly candidates: readonly ApplyCandidate[];
  /** Candidate ids the person included; others are left out. */
  readonly include: ReadonlySet<string>;
  readonly existing: readonly CaptionCue[];
  readonly resolutions: Readonly<Record<string, OverlapResolution>>;
  /** Resolve overlaps involving new captions automatically when no explicit choice is given. */
  readonly autoFitNewOverlaps?: boolean | undefined;
}): TranscriptApplyResult {
  const chosen = input.candidates.filter((candidate) => input.include.has(candidate.candidateId));
  const problems = chosen.filter((candidate) => candidate.problem !== null);
  let order = 0;
  const working: Working[] = input.existing.map((cue) => ({
    id: cue.clipId,
    isNew: false,
    startMs: cue.startMs,
    endMs: cue.endMs,
    text: cue.text,
    ...(cue.originalText ? { originalText: cue.originalText } : {}),
    ...(cue.translatedText ? { translatedText: cue.translatedText } : {}),
    speaker: cue.speaker ?? null,
    captionId: cue.clipId,
    order: order++,
  }));
  for (const candidate of chosen) {
    if (candidate.problem) continue;
    working.push({
      id: candidate.candidateId,
      isNew: true,
      startMs: candidate.startMs,
      endMs: candidate.endMs,
      text: normalizeCaptionText(candidate.text),
      speaker: candidate.speaker,
      captionId: candidate.captionId,
      order: order++,
    });
  }

  const applied: AppliedResolution[] = [];
  const rejected: { key: string; reason: string }[] = [];
  const rejectedKeys = new Set<string>();
  let unresolved: UnresolvedOverlap[] = [];
  for (let guard = 0; guard < 10_000; guard += 1) {
    const pair = firstOverlap(working);
    if (!pair) break;
    const [earlier, later] = pair;
    const key = pairKey(earlier, later);
    const options = optionsFor(earlier, later);
    const given = input.resolutions[key];
    let accepted = given && options.find((option) => sameResolution(option, given));
    let automatic = false;
    if (!accepted && !given && input.autoFitNewOverlaps) {
      accepted = autoResolutionFor(earlier, later, options) ?? undefined;
      automatic = accepted !== undefined;
    }
    if (!accepted) {
      if (given && !rejectedKeys.has(key)) {
        rejectedKeys.add(key);
        rejected.push({ key, reason: 'not-offered' });
      }
      unresolved = collectUnresolved(working);
      break;
    }
    const overlapMs =
      accepted.kind === 'trim'
        ? Math.max(
            0,
            Math.min(earlier.endMs, later.endMs) - Math.max(earlier.startMs, later.startMs),
          )
        : undefined;
    const failure = applyResolution(working, earlier, later, accepted);
    if (failure) {
      rejected.push({ key, reason: failure });
      unresolved = collectUnresolved(working);
      break;
    }
    applied.push({
      key,
      resolution: accepted,
      ...(automatic ? { automatic: true } : {}),
      ...(overlapMs !== undefined ? { overlapMs } : {}),
    });
  }

  const added = working.filter((item) => item.isNew).map((item) => item.captionId);
  const tooMany = working.length > MAX_APPLIED_CAPTIONS;
  const blocked = unresolved.length > 0 || problems.length > 0 || tooMany || rejected.length > 0;
  const cues: CaptionCue[] | null = blocked
    ? null
    : ordered(working).map((item) => ({
        clipId: item.captionId,
        startMs: item.startMs,
        endMs: item.endMs,
        text: item.text,
        ...(item.originalText ? { originalText: item.originalText } : {}),
        ...(item.translatedText ? { translatedText: item.translatedText } : {}),
        ...(item.speaker && normalizeSpeaker(item.speaker)
          ? { speaker: normalizeSpeaker(item.speaker)! }
          : {}),
      }));
  return { cues, added, unresolved, problems, resolutions: applied, rejected, tooMany };
}

/** All overlaps still standing, for display; resolving one may change the others. */
function collectUnresolved(working: readonly Working[]): UnresolvedOverlap[] {
  const sorted = ordered(working);
  const found: UnresolvedOverlap[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const current = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j += 1) {
      const next = sorted[j]!;
      if (next.startMs >= current.endMs) break;
      if (!current.isNew && !next.isNew) continue;
      found.push({
        key: pairKey(current, next),
        earlier: party(current),
        later: party(next),
        options: optionsFor(current, next),
      });
    }
  }
  return found;
}

/** Applies one accepted resolution in place. Returns a reason when it cannot be applied. */
function applyResolution(
  working: Working[],
  earlier: Working,
  later: Working,
  resolution: OverlapResolution,
): string | null {
  if (resolution.kind === 'join') {
    const text = `${earlier.text}\n${later.text}`;
    if (captionTextProblem(text) !== null) return 'joined-text-too-long';
    earlier.endMs = Math.max(earlier.endMs, later.endMs);
    earlier.text = text;
    earlier.speaker = earlier.speaker === later.speaker ? earlier.speaker : null;
    earlier.id = `${earlier.id}+${later.id}`;
    working.splice(working.indexOf(later), 1);
    return null;
  }
  const target = earlier.id === resolution.target ? earlier : later;
  if (resolution.kind === 'skip') {
    working.splice(working.indexOf(target), 1);
    return null;
  }
  // Trim: the earlier caption ends where the later one starts, or the later one starts where the
  // earlier one ends. The other caption is untouched.
  if (target === earlier) {
    const endMs = later.startMs;
    if (endMs - earlier.startMs < MIN_CAPTION_MS) return 'trim-too-short';
    earlier.endMs = endMs;
  } else {
    const startMs = earlier.endMs;
    if (later.endMs - startMs < MIN_CAPTION_MS) return 'trim-too-short';
    later.startMs = startMs;
  }
  return null;
}
