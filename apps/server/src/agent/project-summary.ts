import type { ProjectMetadata, RationalTime } from '@kator/contracts';
import {
  GROUP_NAME_ATTR,
  MOTION_ATTR,
  clipBlend,
  parseClipMotionSequence,
  planMotionSequence,
  clipDuckOthers,
  clipFades,
  clipFraming,
  clipKeyframes,
  keyframesToClipStart,
  clipLinkId,
  clipLook,
  clipMasks,
  clipShape,
  clipPlaysEmbeddedAudio,
  clipSpeed,
  clipTimelineDuration,
  clipVolume,
  compareRationalTime,
  filmScopes,
  findCaptionTrack,
  isGroupClip,
  isCaptionClip,
  rationalTimeToSeconds,
  type ParsedFilmDocument,
  transitionAt,
  transitionFilm,
} from '@kator/core';
import { ServerOperationError } from '../project/project-manager.js';
import { readTemplateProps } from '../templates/template-clips.js';

/** Clip bytes per reply, leaving room for tracks and locks under the 32 KiB tool-result bound. */
const MAX_CLIP_BYTES_PER_PAGE = 24 * 1024;

type ParsedClip = ParsedFilmDocument['tracks'][number]['clips'][number];

function seconds(time: RationalTime): number {
  return Math.round(rationalTimeToSeconds(time) * 1000) / 1000;
}

const flagOn = (value: string | true | undefined) => value === true || value === 'true';

function clipKind(clip: ParsedClip): string {
  if (isCaptionClip(clip)) return 'subtitle';
  if (isGroupClip(clip)) return 'group';
  if (clip.tag === 'iframe') {
    const template = clip.attrs['data-kator-template'];
    return template === 'shape' ? 'shape' : template ? 'title' : 'html';
  }
  return clip.tag === 'img' ? 'image' : clip.tag;
}

function motionSequenceIdOf(clip: ParsedClip): string | undefined {
  const raw = clip.attrs[MOTION_ATTR];
  if (typeof raw !== 'string') return undefined;
  try {
    return parseClipMotionSequence(raw).sequenceId;
  } catch {
    return undefined;
  }
}

function parseCursor(cursor: unknown, clipCount: number): number {
  if (cursor === undefined) return 0;
  const offset = typeof cursor === 'string' && /^\d{1,7}$/.test(cursor) ? Number(cursor) : NaN;
  if (!Number.isSafeInteger(offset) || offset >= clipCount) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'get_project_summary.cursor must be a nextCursor returned by this tool',
      400,
    );
  }
  return offset;
}

/**
 * What an agent needs to address the timeline: every clip with its ID and exact times, in the
 * form edit commands take. Clips are in timeline order, so the first page holds the start of the
 * film. Media is named by asset ID and file name only; locators stay server-side. Subtitle text
 * is left out: it is transcript content, which needs its own consent before it reaches a provider
 * (docs/04-agent-intelligence.md).
 */
export function buildProjectSummary(input: {
  readonly projectDir: string;
  readonly metadata: ProjectMetadata;
  readonly document: ParsedFilmDocument;
  readonly shotFiles?: Readonly<Record<string, string>> | undefined;
  readonly cursor?: unknown;
}) {
  const { metadata, document } = input;
  // The pieces of a group are listed as clips too, at their times on the timeline.
  const scopes = filmScopes(document).map(({ groupId, tracks }) => ({
    groupId,
    tracks,
    film: transitionFilm({ ...document, tracks }, metadata),
  }));
  const ordered = scopes
    .flatMap((scope) =>
      scope.tracks.flatMap((track) =>
        track.clips.map((clip) => ({ scope, trackId: track.id, clip })),
      ),
    )
    .sort((a, b) => compareRationalTime(a.clip.at, b.clip.at));
  const templateProps = readTemplateProps(input.projectDir, document, input.shotFiles);

  const describe = ({ scope, trackId, clip }: (typeof ordered)[number]) => {
    const asset = metadata.assets.find(
      (a) => a.aliasPath === clip.sourcePath || a.locator === clip.sourcePath,
    );
    const templateId = clip.attrs['data-kator-template'];
    const props = templateProps[clip.id];
    const duration = clipTimelineDuration(clip);
    const speed = clipSpeed(clip);
    const linkId = clipLinkId(clip);
    const framing = clipFraming(clip);
    const look = clipLook(clip);
    const blend = clipBlend(clip);
    const fades = clipFades(clip);
    const keyframes = keyframesToClipStart(clipKeyframes(clip), clip);
    const masks = clipMasks(clip);
    const shape = clipShape(clip);
    const volume = clipVolume(clip);
    const duckOthers = clipDuckOthers(clip);
    const name = isGroupClip(clip) ? clip.attrs[GROUP_NAME_ATTR] : undefined;
    const motionSequenceId = motionSequenceIdOf(clip);
    const transition = transitionAt(scope.film, clip.id)?.transition;
    return {
      id: clip.id,
      trackId,
      ...(scope.groupId ? { groupId: scope.groupId } : {}),
      kind: clipKind(clip),
      ...(motionSequenceId ? { motionSequenceId } : {}),
      ...(typeof name === 'string' ? { name } : {}),
      startSeconds: seconds(clip.at),
      durationSeconds: seconds(duration),
      at: clip.at,
      sourceIn: clip.sourceIn,
      sourceOut: clip.sourceOut,
      ...(asset
        ? { assetId: asset.assetId, file: asset.aliasPath.split('/').pop() ?? asset.assetId }
        : {}),
      ...(typeof templateId === 'string' ? { templateId } : {}),
      ...(props ? { props } : {}),
      ...(speed !== 1 ? { speed } : {}),
      // Clips with the same link are edited together: naming one of them is enough.
      ...(linkId ? { linkId } : {}),
      ...(clipPlaysEmbeddedAudio(clip) ? {} : { ownSound: false }),
      // From the clip before; made of the fades, keyframes and mask that follow.
      ...(transition ? { transition } : {}),
      // An edit command replaces a whole setting, so the agent has to see what is there.
      ...(framing ? { framing } : {}),
      ...(look ? { look } : {}),
      ...(blend ? { blend } : {}),
      ...(fades ? { fades } : {}),
      // Timed from the clip's start, as an agent sends them.
      ...(keyframes.length ? { keyframes } : {}),
      ...(shape ? { shape } : {}),
      ...(masks.length ? { masks } : {}),
      ...(volume !== 100 ? { volume } : {}),
      ...(duckOthers !== null ? { duckOthers } : {}),
      ...(clip.disabled ? { disabled: true } : {}),
    };
  };

  const offset = parseCursor(input.cursor, ordered.length);
  const allMotionSequences: Record<string, unknown>[] = [];
  if (offset === 0) {
    for (const scope of scopes) {
      for (const track of scope.tracks) {
        for (const clip of track.clips) {
          const raw = clip.attrs[MOTION_ATTR];
          if (typeof raw !== 'string') continue;
          const motion = parseClipMotionSequence(raw);
          const plan = planMotionSequence(motion.sequence, metadata.defaultTimebase);
          allMotionSequences.push({
            sequenceId: motion.sequenceId,
            clipId: clip.id,
            trackId: track.id,
            packId: motion.sequence.packId,
            background: motion.sequence.background,
            moves: motion.sequence.moves,
            frameCount: plan.frameCount,
            durationSeconds: seconds({
              ticks: String(plan.frameCount),
              rateNumerator: metadata.defaultTimebase.rateNumerator,
              rateDenominator: metadata.defaultTimebase.rateDenominator,
            }),
            steps: plan.steps.map((step) => ({
              index: step.index,
              moveId: step.moveId,
              label: step.label,
              startFrame: step.startFrame,
              endFrame: step.endFrame,
              cueFrame: step.cueFrame,
              cueSeconds: seconds({
                ticks: String(step.cueFrame),
                rateNumerator: metadata.defaultTimebase.rateNumerator,
                rateDenominator: metadata.defaultTimebase.rateDenominator,
              }),
              startSeconds: seconds({
                ticks: String(step.startFrame),
                rateNumerator: metadata.defaultTimebase.rateNumerator,
                rateDenominator: metadata.defaultTimebase.rateDenominator,
              }),
              endSeconds: seconds({
                ticks: String(step.endFrame),
                rateNumerator: metadata.defaultTimebase.rateNumerator,
                rateDenominator: metadata.defaultTimebase.rateDenominator,
              }),
              speed: step.speed,
              pauseAfterMs: motion.sequence.moves[step.index]?.pauseAfterMs ?? 0,
            })),
            cues: plan.cues.map((cue) => ({
              stepIndex: cue.stepIndex,
              moveId: cue.moveId,
              label: cue.label,
              soundId: cue.soundId,
              frame: cue.frame,
              seconds: seconds(cue.time),
            })),
          });
        }
      }
    }
  }
  const MAX_MOTION_SUMMARY_BYTES = 12 * 1024;
  const motionSequences: Record<string, unknown>[] = [];
  let motionBytes = 0;
  for (const sequence of allMotionSequences) {
    const size = Buffer.byteLength(JSON.stringify(sequence)) + 1;
    if (motionSequences.length > 0 && motionBytes + size > MAX_MOTION_SUMMARY_BYTES) break;
    motionSequences.push(sequence);
    motionBytes += size;
  }
  const clips: ReturnType<typeof describe>[] = [];
  let bytes = 0;
  const clipBudget = Math.max(2 * 1024, MAX_CLIP_BYTES_PER_PAGE - motionBytes);
  for (const entry of ordered.slice(offset)) {
    const described = describe(entry);
    bytes += Buffer.byteLength(JSON.stringify(described)) + 1;
    if (clips.length > 0 && bytes > clipBudget) break;
    clips.push(described);
  }
  const next = offset + clips.length;
  const captionTrack = findCaptionTrack(document);

  return {
    projectId: metadata.projectId,
    name: metadata.name,
    activeRevision: metadata.activeRevision,
    timebase: metadata.defaultTimebase,
    stage: { width: document.width, height: document.height },
    captionTrack: captionTrack
      ? {
          id: captionTrack.id,
          cueCount: captionTrack.clips.filter((c) => !c.disabled && isCaptionClip(c)).length,
        }
      : null,
    tracks: scopes.flatMap(({ groupId, tracks }) =>
      tracks.map((t) => ({
        id: t.id,
        ...(groupId ? { groupId } : {}),
        locked: t.locked,
        ...(flagOn(t.attrs['muted']) ? { muted: true } : {}),
        ...(flagOn(t.attrs['hidden']) ? { hidden: true } : {}),
        clipCount: t.clips.length,
      })),
    ),
    locks: metadata.locks,
    // Bounded like the clips, and the same on every page, so only the first one has them.
    ...(offset === 0 && document.markers ? { markers: document.markers.slice(0, 50) } : {}),
    ...(offset === 0 && (document.markers?.length ?? 0) > 50
      ? { markerCount: document.markers?.length }
      : {}),
    ...(offset === 0 && motionSequences.length ? { motionSequences } : {}),
    ...(offset === 0 && allMotionSequences.length > motionSequences.length
      ? { motionSequenceCount: allMotionSequences.length }
      : {}),
    clips,
    ...(next < ordered.length ? { nextCursor: String(next) } : {}),
  };
}
