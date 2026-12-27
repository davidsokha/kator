import type { CaptionCue, EditCommand } from '@kator/contracts';
import {
  DEFAULT_CAPTION_STYLE,
  MIN_CAPTION_MS,
  SPEED_MAX,
  SPEED_MIN,
  rationalTimeToSeconds,
  sourceTimeAtOffset,
  speedDuration,
} from '@kator/core';
import {
  MAX_EDIT_COMMANDS,
  captionCuesOf,
  captionTrackOf,
  clipSettingPlan,
  frameToMs,
  fromFrames,
  isPropertyLocked,
  linkedPartners,
  planSplit,
  planTrimEdge,
  toFrames,
  withLinkedClips,
  type EditPlan,
  type RefusedEdit,
} from './edit-planning.js';
import { clipAtSource, sourceMsAt, tidyTurn } from './keyframe-view.js';
import { isSheet } from './picture-layout.js';
import type {
  FreezeFrameRequest,
  TimelineClipView,
  WorkspaceProjectView,
} from './workspace-store.js';

/**
 * Ripple edits: removing a clip or changing its length and closing (or opening) the timeline
 * behind it. On the main picture track the whole film moves, so sound, titles, subtitles and markers
 * stay with the picture they belong to. On any other track only that track moves.
 *
 * Locked tracks stay where they are. A ripple that would put clips on top of each other, or pull a
 * clip away from the one it is linked to, is refused as a whole.
 */

interface Span {
  readonly start: number;
  readonly end: number;
}

const refuse = (reason: string): RefusedEdit => ({ ok: false, reason });

function spanOf(project: WorkspaceProjectView, clip: TimelineClipView): Span {
  const start = toFrames(clip.startTime, project);
  return { start, end: start + toFrames(clip.durationTime, project) };
}

function mainTrackId(project: WorkspaceProjectView): string | undefined {
  return project.tracks.find((track) => track.kind === 'video')?.id;
}

/** The union of spans, without the parts that `keep` still covers. */
function subtractSpans(spans: readonly Span[], keep: readonly Span[]): Span[] {
  const edges = [...new Set([...spans, ...keep].flatMap(({ start, end }) => [start, end]))].sort(
    (a, b) => a - b,
  );
  const covers = (list: readonly Span[], from: number) =>
    list.some(({ start, end }) => start <= from && end > from);
  const out: Span[] = [];
  edges.slice(0, -1).forEach((from, index) => {
    const to = edges[index + 1]!;
    if (!covers(spans, from) || covers(keep, from)) return;
    const last = out.at(-1);
    if (last?.end === from) out[out.length - 1] = { start: last.start, end: to };
    else out.push({ start: from, end: to });
  });
  return out;
}

interface RetimeInput {
  readonly project: WorkspaceProjectView;
  readonly removed: ReadonlySet<string>;
  /** Clips that keep their start and get another length. */
  readonly lengths: ReadonlyMap<string, number>;
  /** Where a timeline frame goes. Never decreasing. */
  readonly map: (frame: number) => number;
  /** Tracks that move, or null when the whole film does, markers included. */
  readonly tracks: ReadonlySet<string> | null;
}

/** The commands that move everything a ripple moves, or why it cannot. */
function retimeCommands(input: RetimeInput): readonly EditCommand[] | RefusedEdit {
  const { project, removed, lengths, map, tracks } = input;
  const tracksById = new Map(project.tracks.map((track) => [track.id, track]));
  const moves = (clip: TimelineClipView) =>
    !tracksById.get(clip.trackId)?.locked && (tracks === null || tracks.has(clip.trackId));
  const staying = project.clips.filter((clip) => !clip.caption && !removed.has(clip.id));

  const deltas = new Map<string, number>();
  for (const clip of staying) {
    const { start } = spanOf(project, clip);
    deltas.set(clip.id, moves(clip) && !lengths.has(clip.id) ? map(start) - start : 0);
  }
  // On a single track, stop at the first clip whose linked partner stays on another track.
  if (tracks !== null) {
    let barrier = Number.POSITIVE_INFINITY;
    for (const clip of staying) {
      if (!deltas.get(clip.id)) continue;
      if (linkedPartners(project, clip).some((partner) => !moves(partner))) {
        barrier = Math.min(barrier, spanOf(project, clip).start);
      }
    }
    for (const clip of staying) {
      if (spanOf(project, clip).start >= barrier) deltas.set(clip.id, 0);
    }
  }
  // Linked clips move by the amount their picture does, even when their edges differ. With several
  // linked pictures the lowest track leads.
  const led = new Set<string>();
  const order = new Map(project.tracks.map((track, index) => [track.id, index]));
  const leaders = staying
    .filter((clip) => tracksById.get(clip.trackId)?.kind === 'video')
    .sort((a, b) => order.get(a.trackId)! - order.get(b.trackId)!);
  for (const clip of leaders) {
    if (led.has(clip.id)) continue;
    const delta = deltas.get(clip.id) ?? 0;
    for (const partner of linkedPartners(project, clip)) {
      if (removed.has(partner.id) || partner.caption || lengths.has(partner.id)) continue;
      // Pictures that follow each other on one track each go where the ripple takes them.
      if (partner.trackId === clip.trackId || led.has(partner.id)) continue;
      if (!moves(partner) && delta !== 0) {
        return refuse(
          `Track ${tracksById.get(partner.trackId)?.label ?? partner.trackId} is locked, and a linked clip on it would lose sync. Unlock the track or unlink the clip.`,
        );
      }
      led.add(partner.id);
      deltas.set(partner.id, delta);
    }
  }

  const byDelta = new Map<number, string[]>();
  for (const clip of staying) {
    const delta = deltas.get(clip.id) ?? 0;
    if (delta === 0) continue;
    if (isPropertyLocked(clip, 'move')) {
      return refuse(`${clip.label} is locked against moving. Unlock it first.`);
    }
    if (spanOf(project, clip).start + delta < 0) {
      return refuse('A linked clip would move before the start of the timeline.');
    }
    byDelta.set(delta, [...(byDelta.get(delta) ?? []), clip.id]);
  }

  for (const track of project.tracks) {
    const spans = staying
      .filter((clip) => clip.trackId === track.id)
      .map((clip) => {
        const before = spanOf(project, clip);
        const start = before.start + (deltas.get(clip.id) ?? 0);
        const length = lengths.get(clip.id) ?? before.end - before.start;
        return { before, after: { start, end: start + length } };
      })
      .sort((a, b) => a.after.start - b.after.start);
    for (let i = 0; i < spans.length; i += 1) {
      for (let j = i + 1; j < spans.length; j += 1) {
        const a = spans[i]!;
        const b = spans[j]!;
        if (b.after.start >= a.after.end) break;
        if (a.before.start < b.before.end && b.before.start < a.before.end) continue;
        return refuse(
          `Clips on track ${track.label} would overlap. Move or trim them first, or delete without closing the gap.`,
        );
      }
    }
  }

  const commands: EditCommand[] = [...byDelta].map(([delta, clipIds]) => ({
    kind: 'shiftClips',
    clipIds,
    delta: fromFrames(delta, project),
  }));

  if (tracks === null) {
    // Markers are on the film, which nothing in an open group moves.
    const markers = (project.inside ? [] : (project.markers ?? [])).flatMap((marker) => {
      const frame = toFrames(marker.at, project);
      const to = map(frame);
      return to === frame ? [] : [{ ...marker, at: fromFrames(to, project) }];
    });
    if (markers.length) commands.push({ kind: 'setMarkers', markers });
  }

  const captions = captionTrackOf(project);
  if (captions && !captions.locked && tracks === null) {
    const { fpsNumerator, fpsDenominator } = project;
    const mapMs = (ms: number) => {
      // Between frames, keep the distance to the frame before.
      const frame = Math.floor((ms * fpsNumerator) / (1000 * fpsDenominator) + 1e-6);
      const rest = ms - frameToMs(frame, project);
      return frameToMs(map(frame), project) + (map(frame + 1) > map(frame) ? rest : 0);
    };
    const before = captionCuesOf(project);
    const after = before.flatMap((cue): CaptionCue[] => {
      if (removed.has(cue.clipId)) return [];
      const startMs = mapMs(cue.startMs);
      const endMs = mapMs(cue.endMs);
      if (startMs === cue.startMs && endMs === cue.endMs) return [cue];
      return endMs - startMs >= MIN_CAPTION_MS ? [{ ...cue, startMs, endMs }] : [];
    });
    if (
      after.length !== before.length ||
      after.some((cue, i) => cue.startMs !== before[i]!.startMs || cue.endMs !== before[i]!.endMs)
    ) {
      commands.push({
        kind: 'setCaptions',
        trackId: captions.id,
        cues: after,
        style: captions.captionStyle ?? DEFAULT_CAPTION_STYLE,
      });
    }
  }
  return commands;
}

/** Removes clips and closes the space they leave. */
export function planRippleRemove(
  project: WorkspaceProjectView,
  selectedClipIds: readonly string[],
): EditPlan {
  const clips = withLinkedClips(project, selectedClipIds);
  if (!clips.length) return refuse('Select timeline clips to remove.');
  if (clips.some((clip) => clip.locked || (clip.lockedProperties?.length ?? 0) > 0)) {
    return refuse('Unlock the selected clips before removing them.');
  }
  const timed = clips.filter((clip) => !clip.caption);
  if (!timed.length) return refuse('Subtitles leave no gap to close. Use Delete to remove them.');
  const removed = new Set(clips.map((clip) => clip.id));
  const main = mainTrackId(project);
  const wholeFilm = timed.some((clip) => clip.trackId === main);
  const cutTracks = new Set(wholeFilm ? [main!] : timed.map((clip) => clip.trackId));
  const onCutTracks = project.clips.filter((clip) => !clip.caption && cutTracks.has(clip.trackId));
  const cuts = subtractSpans(
    onCutTracks.filter((clip) => removed.has(clip.id)).map((clip) => spanOf(project, clip)),
    onCutTracks.filter((clip) => !removed.has(clip.id)).map((clip) => spanOf(project, clip)),
  );
  const map = (frame: number) =>
    frame - cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(frame, cut.end) - cut.start), 0);
  const retimed = retimeCommands({
    project,
    removed,
    lengths: new Map(),
    map,
    tracks: wholeFilm ? null : cutTracks,
  });
  if ('ok' in retimed) return retimed;
  // Selected subtitles that `setCaptions` did not already leave out.
  const replacesCaptions = retimed.some((command) => command.kind === 'setCaptions');
  const commands: EditCommand[] = [
    ...clips
      .filter((clip) => !clip.caption || !replacesCaptions)
      .map((clip) => ({ kind: 'removeClip' as const, clipId: clip.id })),
    ...retimed,
  ];
  if (commands.length > MAX_EDIT_COMMANDS) {
    return refuse('That is too many clips for one ripple delete. Remove fewer at a time.');
  }
  return {
    ok: true,
    commands,
    preview: { start: cuts[0]?.start ?? 0, length: 0 },
    summary: 'Ripple delete selected clips',
  };
}

/** Later than any project, so a clip put there has nothing before it on the timeline. */
const FAR_FRAME = 1_000_000_000;

/**
 * Moves one edge of a clip, and those linked to it, and closes or opens the timeline behind it.
 * The clip keeps its start whichever edge moves; only the source limits how far it can grow.
 */
export function planRippleTrim(
  project: WorkspaceProjectView,
  clipId: string,
  edge: 'start' | 'end',
  deltaFrames: number,
): EditPlan {
  const clip = project.clips.find((item) => item.id === clipId);
  // Subtitles have no source to uncover and nothing to pull along.
  if (!clip || clip.caption) return planTrimEdge(project, clipId, edge, deltaFrames);
  const group = [clip, ...linkedPartners(project, clip)];
  const trimmed = planTrimEdge(
    {
      ...project,
      clips: group.map((item) => ({
        ...item,
        startTime: fromFrames(toFrames(item.startTime, project) + FAR_FRAME, project),
      })),
    },
    clipId,
    edge,
    deltaFrames,
  );
  if (!trimmed.ok) return trimmed;
  const change = trimmed.preview.length - toFrames(clip.durationTime, project);
  const lengths = new Map(
    group.map((item) => [item.id, toFrames(item.durationTime, project) + change]),
  );
  const main = mainTrackId(project);
  const lead = group.find((item) => item.trackId === main) ?? clip;
  const { start, end } = spanOf(project, lead);
  const cutFrom = edge === 'start' ? start : end + Math.min(0, change);
  const cutTo = edge === 'start' ? start - Math.min(0, change) : end;
  const retimed = retimeCommands({
    project,
    removed: new Set(),
    lengths,
    map: (frame) =>
      change < 0
        ? frame - Math.max(0, Math.min(frame, cutTo) - cutFrom)
        : // Uncovered frames open up at the edge that moved.
          (edge === 'start' ? frame > start : frame >= end)
          ? frame + change
          : frame,
    tracks: lead.trackId === main ? null : new Set(group.map((item) => item.trackId)),
  });
  if ('ok' in retimed) return retimed;
  return {
    ok: true,
    // The start does not move, so the moves of an ordinary start trim are left out.
    commands: [...trimmed.commands.filter((command) => command.kind === 'trim'), ...retimed],
    preview: {
      start: toFrames(clip.startTime, project),
      length: trimmed.preview.length,
    },
    summary: `Ripple trim ${clip.label}`,
  };
}

export interface SpeedChange {
  readonly speed: number;
  /** Moves what follows so the clip neither covers it nor leaves a gap. */
  readonly ripple: boolean;
}

/** Frames of source a clip uses, at normal speed. */
export function sourceFramesOf(project: WorkspaceProjectView, clip: TimelineClipView): number {
  return clip.sourceIn && clip.sourceOut
    ? toFrames(clip.sourceOut, project) - toFrames(clip.sourceIn, project)
    : toFrames(clip.durationTime, project);
}

/** The speed at which a clip lasts `frames`, rounded as it is saved. */
export function speedForDuration(
  project: WorkspaceProjectView,
  clip: TimelineClipView,
  frames: number,
): number {
  const { sourceIn, sourceOut } = clip;
  const source =
    sourceIn && sourceOut
      ? rationalTimeToSeconds(sourceOut) - rationalTimeToSeconds(sourceIn)
      : rationalTimeToSeconds(clip.durationTime);
  const seconds = (frames * project.fpsDenominator) / project.fpsNumerator;
  const speed = Math.round((source / seconds) * 1_000_000) / 1_000_000;
  // A length equal to the source's is normal speed, not 0.99999.
  return Math.abs(speed - 1) < 1e-4 ? 1 : speed;
}

/** Changes a clip's speed, and that of the clips linked to it. */
export function planSpeed(
  project: WorkspaceProjectView,
  clipId: string,
  { speed, ripple }: SpeedChange,
): EditPlan {
  const clip = project.clips.find((item) => item.id === clipId);
  if (!clip) return refuse('That clip is no longer on the timeline.');
  const playable = (item: TimelineClipView) =>
    !item.caption &&
    !isSheet(item) &&
    project.media.find((media) => media.id === item.mediaId)?.kind !== 'image';
  if (!playable(clip)) return refuse('Only video and audio clips have a speed.');
  if (!Number.isFinite(speed) || speed < SPEED_MIN || speed > SPEED_MAX) {
    return refuse(`Speed must be from ${String(SPEED_MIN * 100)}% to ${String(SPEED_MAX * 100)}%.`);
  }
  if ((clip.speed ?? 1) === speed) return refuse('No change.');
  const group = [clip, ...linkedPartners(project, clip).filter(playable)];
  if (group.some((item) => item.locked || (item.lockedProperties?.length ?? 0) > 0)) {
    return refuse('Unlock the clip and the clips linked to it before changing the speed.');
  }
  const timebase = { rateNumerator: project.fpsNumerator, rateDenominator: project.fpsDenominator };
  const zero = fromFrames(0, project);
  const lengths = new Map(
    group.map((item) => [
      item.id,
      toFrames(
        speedDuration(item.sourceIn ?? zero, item.sourceOut ?? item.durationTime, speed, timebase),
        project,
      ),
    ]),
  );
  const commands: EditCommand[] = group.map((item) => ({
    kind: 'setSpeed',
    clipId: item.id,
    speed,
  }));
  const span = spanOf(project, clip);
  const newLength = lengths.get(clipId)!;
  if (ripple) {
    const main = mainTrackId(project);
    // The picture on the main track decides, even when its sound is the clip that is open.
    const lead = group.find((item) => item.trackId === main) ?? clip;
    const { start, end } = spanOf(project, lead);
    const leadLength = lengths.get(lead.id)!;
    const ratio = leadLength / Math.max(1, end - start);
    const retimed = retimeCommands({
      project,
      removed: new Set(),
      lengths,
      map: (frame) =>
        frame <= start
          ? frame
          : frame < end
            ? start + Math.round((frame - start) * ratio)
            : frame + leadLength - (end - start),
      tracks: lead.trackId === main ? null : new Set(group.map((item) => item.trackId)),
    });
    if ('ok' in retimed) return retimed;
    commands.push(...retimed);
  } else {
    for (const item of group) {
      const own = spanOf(project, item);
      const end = own.start + lengths.get(item.id)!;
      const covers = project.clips.some((other) => {
        if (other.id === item.id || other.trackId !== item.trackId) return false;
        const o = spanOf(project, other);
        return o.start >= own.end && o.start < end;
      });
      if (covers) {
        return refuse(
          'The clip would cover the next one. Turn on "Move later clips", or make room first.',
        );
      }
    }
  }
  const plan = clipSettingPlan(
    `Set ${clip.label} to ${String(Number((speed * 100).toFixed(2)))}% speed`,
    commands,
  );
  return plan.ok ? { ...plan, preview: { start: span.start, length: newLength } } : plan;
}

/** How long a new freeze frame holds. Dragging its edge changes that, as for any picture. */
export const FREEZE_SECONDS = 2;

/**
 * Finds the frame to freeze: that of the selected video under the playhead, or else of the topmost
 * one. Refuses here, before a picture is made, when the frame could not be placed.
 */
export function chooseFreezeFrame(
  project: WorkspaceProjectView,
  frame: number,
  selectedClipIds: readonly string[],
): { readonly ok: true; readonly request: FreezeFrameRequest } | RefusedEdit {
  const order = new Map(project.tracks.map((track, index) => [track.id, index]));
  const under = project.clips
    .filter((clip) => {
      const track = project.tracks.find((item) => item.id === clip.trackId);
      const { start, end } = spanOf(project, clip);
      return (
        track?.kind === 'video' &&
        !track.hidden &&
        frame >= start &&
        frame < end &&
        project.media.find((item) => item.id === clip.mediaId)?.kind === 'video'
      );
    })
    .sort((a, b) => (order.get(b.trackId) ?? 0) - (order.get(a.trackId) ?? 0));
  const clip = under.find((item) => selectedClipIds.includes(item.id)) ?? under[0];
  if (!clip) return refuse('Place the playhead on a video clip to freeze its frame.');
  const timebase = { rateNumerator: project.fpsNumerator, rateDenominator: project.fpsDenominator };
  const offset = fromFrames(frame - spanOf(project, clip).start, project);
  const shown = sourceTimeAtOffset(
    clip.sourceIn ?? fromFrames(0, project),
    offset,
    clip.speed ?? 1,
    timebase,
  );
  const request: FreezeFrameRequest = {
    clipId: clip.id,
    newClipId: `freeze-${crypto.randomUUID().slice(0, 12)}`,
    frame,
    mediaId: clip.mediaId,
    atSeconds: rationalTimeToSeconds(shown),
  };
  const plan = planFreezeFrame(project, request, clip.mediaId);
  return plan.ok ? { ok: true, request } : plan;
}

/**
 * Cuts a clip at the frame and holds a picture of that frame there, moving everything after it
 * later. The clip's linked sound is cut at the same place, so it waits for the picture.
 */
export function planFreezeFrame(
  project: WorkspaceProjectView,
  { clipId, newClipId, frame }: FreezeFrameRequest,
  stillMediaId: string,
): EditPlan {
  const clip = project.clips.find((item) => item.id === clipId);
  if (!clip) return refuse('That clip is no longer on the timeline.');
  if (clip.locked || (clip.lockedProperties?.length ?? 0) > 0) {
    return refuse('Unlock the clip before adding a freeze frame.');
  }
  const { start, end } = spanOf(project, clip);
  if (frame < start || frame >= end) {
    return refuse('Place the playhead on a video clip to freeze its frame.');
  }
  const hold = Math.max(
    1,
    Math.round((FREEZE_SECONDS * project.fpsNumerator) / project.fpsDenominator),
  );
  const at = fromFrames(frame, project);
  const cut = frame > start ? planSplit(project, clipId, frame) : null;
  if (cut && !cut.ok) return cut;
  const cuts = cut?.commands ?? [];
  const secondHalves = new Map(
    cuts.flatMap((command) =>
      command.kind === 'split' ? [[command.clipId, command.newClipId] as const] : [],
    ),
  );
  const linkId = cuts.flatMap((command) =>
    command.kind === 'setLink' && command.linkId ? [command.linkId] : [],
  )[0];
  // The timeline as the cut leaves it.
  const view: WorkspaceProjectView = {
    ...project,
    clips: project.clips.flatMap((item): TimelineClipView[] => {
      const secondId = secondHalves.get(item.id);
      if (!secondId) return [item];
      const span = spanOf(project, item);
      return [
        { ...item, durationTime: fromFrames(frame - span.start, project) },
        {
          ...item,
          id: secondId,
          startTime: at,
          durationTime: fromFrames(span.end - frame, project),
          linkId,
        },
      ];
    }),
  };
  const retimed = retimeCommands({
    project: view,
    removed: new Set(),
    lengths: new Map(),
    map: (value) => (value >= frame ? value + hold : value),
    tracks:
      clip.trackId === mainTrackId(project)
        ? null
        : new Set([clip, ...linkedPartners(project, clip)].map((item) => item.trackId)),
  });
  if ('ok' in retimed) return retimed;
  // A clip that had to stay, such as one linked to another track, may be where the picture goes.
  const shifted = new Set(
    retimed.flatMap((command) => (command.kind === 'shiftClips' ? command.clipIds : [])),
  );
  const covers = view.clips.some((item) => {
    if (item.trackId !== clip.trackId) return false;
    const { start: from, end: to } = spanOf(view, item);
    return shifted.has(item.id)
      ? from < frame && to + hold > frame
      : from >= frame && from < frame + hold;
  });
  if (covers) {
    return refuse(
      'The freeze frame would cover a later clip that cannot move. Unlink that clip or make room first.',
    );
  }
  // A moving picture stays where it is on the frozen frame.
  const still = clipAtSource(
    clip,
    sourceMsAt(clip, at, project.fpsDenominator / project.fpsNumerator),
  );
  const commands: EditCommand[] = [
    ...cuts,
    // A marker on the frozen frame stays on it.
    ...retimed.flatMap((command): EditCommand[] => {
      if (command.kind !== 'setMarkers') return [command];
      const markers = command.markers.filter(
        (marker) => toFrames(marker.at, project) !== frame + hold,
      );
      return markers.length ? [{ ...command, markers }] : [];
    }),
    {
      kind: 'insertClip',
      clipId: newClipId,
      mediaId: stillMediaId,
      trackId: clip.trackId,
      at,
      sourceIn: fromFrames(0, project),
      sourceOut: fromFrames(hold, project),
    },
    ...(still.framing
      ? [{ kind: 'setFraming' as const, clipId: newClipId, framing: tidyTurn(still.framing) }]
      : []),
    ...(still.look ? [{ kind: 'setClipLook' as const, clipId: newClipId, look: still.look }] : []),
    ...(still.blend
      ? [{ kind: 'setClipBlend' as const, clipId: newClipId, blend: still.blend }]
      : []),
    ...(still.shape
      ? [{ kind: 'setShape' as const, clipId: newClipId, shape: tidyTurn(still.shape) }]
      : []),
    ...(clip.masks?.length
      ? [{ kind: 'setMasks' as const, clipId: newClipId, masks: clip.masks }]
      : []),
  ];
  if (commands.length > MAX_EDIT_COMMANDS) {
    return refuse('Too many clips would have to move for this freeze frame.');
  }
  return {
    ok: true,
    commands,
    preview: { start: frame, length: hold },
    summary: `Freeze a frame of ${clip.label}`,
  };
}
