import type { CaptionCue, EditCommand, RationalTime } from '@kator/contracts';
import { captionTrackStyle, clipToCaptionCue, isCaptionClip, isCaptionTrack } from './captions.js';
import {
  SPEED_ATTR,
  clipSpeed,
  clipTimelineDuration,
  sourceTimeAtOffset,
  speedDuration,
  type ParsedFilmDocument,
} from './film.js';
import { contentsEnd, filmGroups, flattenGroups, type FilmGroup } from './groups.js';
import { clipKeyframes, keyframesFromClipStart } from './keyframes.js';
import { clipLinkId, clipPlaysEmbeddedAudio } from './links.js';
import {
  applyFramingEdit,
  clipDuckOthers,
  clipBlend,
  clipFades,
  clipFraming,
  clipLook,
  clipMasks,
  clipVolume,
} from './reel.js';
import { clipShape } from './shape.js';
import {
  addRationalTime,
  compareRationalTime,
  createRationalTime,
  subtractRationalTime,
} from './timing.js';

interface ClipPlacement {
  readonly trackId: string;
  readonly at: RationalTime;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
  readonly speed: number;
  readonly duration: RationalTime;
  readonly linkId: string | null;
  readonly embeddedAudio: boolean;
}

function speedCommand(clipId: string, clip: ClipPlacement): EditCommand {
  return clip.speed === 1
    ? { kind: 'setSpeed', clipId, speed: 1 }
    : { kind: 'setSpeed', clipId, speed: clip.speed, duration: clip.duration };
}

/**
 * Whether reversing the commands one by one brings a film's groups back as they were. A group's
 * length follows its contents only while it shows all of them, and a piece's time on the film
 * follows its group, so edits of a shortened group, or of a group and its pieces at once, do not.
 */
function keepsGroups(
  before: ParsedFilmDocument,
  groups: ReadonlyMap<string, FilmGroup>,
  commands: readonly EditCommand[],
): boolean {
  const named = new Set(
    commands.flatMap((cmd) => [
      ...('clipId' in cmd ? [cmd.clipId] : []),
      ...('clipIds' in cmd ? cmd.clipIds : []),
      ...('trackId' in cmd ? [cmd.trackId] : []),
      ...(cmd.kind === 'addTrack' && cmd.groupId ? [cmd.groupId] : []),
    ]),
  );
  return [...groups.values()].every(({ clip, tracks }) => {
    const inside = tracks.some(
      (track) => named.has(track.id) || track.clips.some((piece) => named.has(piece.id)),
    );
    const end = contentsEnd(tracks, before.timebase);
    return !inside || (!named.has(clip.id) && compareRationalTime(clip.sourceOut, end) === 0);
  });
}

/**
 * Computes the commands that reverse `commands` when they are applied to `before`. Each reverse
 * command names a clip by ID, so undoing an edit restores only the clips that edit touched and
 * keeps any other change made to the project since (for example by an agent).
 *
 * Returns null when a command cannot be reversed this way (removing anything
 * but a caption, templates and overrides), or when the
 * commands name a clip that `before` does not contain. The result is not validated here: the
 * server checks it like any other edit, and refuses it if the clips changed incompatibly.
 */
export function invertEditCommands(
  before: ParsedFilmDocument,
  commands: readonly EditCommand[],
): EditCommand[] | null {
  // Pieces of groups are named by their IDs and film times, like any clip.
  const groups = filmGroups(before);
  if (groups.size && !keepsGroups(before, groups, commands)) return null;
  const { tracks } = flattenGroups(before);
  const state = new Map<string, ClipPlacement>();
  for (const track of tracks) {
    for (const clip of track.clips) {
      state.set(clip.id, {
        trackId: track.id,
        at: clip.at,
        sourceIn: clip.sourceIn,
        sourceOut: clip.sourceOut,
        speed: clipSpeed(clip),
        duration: clipTimelineDuration(clip),
        linkId: clipLinkId(clip),
        embeddedAudio: clipPlaysEmbeddedAudio(clip),
      });
    }
  }

  const inverse: EditCommand[] = [];
  let stage = { width: before.width, height: before.height };
  const markers = new Map((before.markers ?? []).map((marker) => [marker.markerId, marker]));
  const trackState = new Map(
    [...before.tracks, ...(before.groups ?? []).flatMap((group) => group.tracks)].map((track) => [
      track.id,
      {
        locked: track.locked,
        muted: track.attrs['muted'] === true,
        hidden: track.attrs['hidden'] === true,
      },
    ]),
  );
  const clipsById = new Map(tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const framing = new Map([...clipsById].map(([id, clip]) => [id, clipFraming(clip)]));
  const keyframes = new Map([...clipsById].map(([id, clip]) => [id, clipKeyframes(clip)]));
  const masks = new Map([...clipsById].map(([id, clip]) => [id, clipMasks(clip)]));
  const shapes = new Map([...clipsById].map(([id, clip]) => [id, clipShape(clip)]));
  const looks = new Map([...clipsById].map(([id, clip]) => [id, clipLook(clip)]));
  const blends = new Map([...clipsById].map(([id, clip]) => [id, clipBlend(clip)]));
  const fades = new Map([...clipsById].map(([id, clip]) => [id, clipFades(clip)]));
  const audio = new Map(
    [...clipsById].map(([id, clip]) => [
      id,
      { volume: clipVolume(clip), duckOthers: clipDuckOthers(clip) },
    ]),
  );
  const captionTracks = new Map(
    before.tracks.filter(isCaptionTrack).map((track) => [
      track.id,
      {
        style: captionTrackStyle(track),
        cues: new Map<string, CaptionCue>(
          track.clips.filter(isCaptionClip).map((clip) => [clip.id, clipToCaptionCue(clip)]),
        ),
      },
    ]),
  );
  // Captions edited by two kinds of command in one batch are restored from the checkpoint.
  let genericCaptionEdit = false;
  for (const cmd of commands) {
    if (cmd.kind === 'addTrack') {
      inverse.unshift({ kind: 'removeTrack', trackId: cmd.trackId });
      trackState.set(cmd.trackId, { locked: false, muted: false, hidden: false });
    } else if (cmd.kind === 'setFraming') {
      const prev = framing.get(cmd.clipId);
      if (prev === undefined) return null;
      inverse.unshift({ kind: 'setFraming', clipId: cmd.clipId, framing: prev });
      framing.set(cmd.clipId, cmd.framing && applyFramingEdit(cmd.framing, null));
    } else if (cmd.kind === 'setKeyframes') {
      const prev = keyframes.get(cmd.clipId);
      const s = state.get(cmd.clipId);
      if (!prev || !s) return null;
      inverse.unshift({ kind: 'setKeyframes', clipId: cmd.clipId, keyframes: prev });
      keyframes.set(
        cmd.clipId,
        cmd.fromClipStart
          ? keyframesFromClipStart(cmd.keyframes, {
              sourceIn: s.sourceIn,
              attrs: { [SPEED_ATTR]: String(s.speed) },
            })
          : [...cmd.keyframes],
      );
    } else if (cmd.kind === 'setShape') {
      const prev = shapes.get(cmd.clipId);
      if (prev === undefined) return null;
      inverse.unshift({ kind: 'setShape', clipId: cmd.clipId, shape: prev });
      shapes.set(cmd.clipId, cmd.shape);
    } else if (cmd.kind === 'setMasks') {
      const prev = masks.get(cmd.clipId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setMasks', clipId: cmd.clipId, masks: prev });
      masks.set(cmd.clipId, [...cmd.masks]);
    } else if (cmd.kind === 'setClipLook') {
      const prev = looks.get(cmd.clipId);
      if (prev === undefined) return null;
      inverse.unshift({ kind: 'setClipLook', clipId: cmd.clipId, look: prev });
      looks.set(cmd.clipId, cmd.look);
    } else if (cmd.kind === 'setClipBlend') {
      const prev = blends.get(cmd.clipId);
      if (prev === undefined) return null;
      inverse.unshift({ kind: 'setClipBlend', clipId: cmd.clipId, blend: prev });
      blends.set(cmd.clipId, cmd.blend);
    } else if (cmd.kind === 'setClipFades') {
      const prev = fades.get(cmd.clipId);
      if (prev === undefined) return null;
      inverse.unshift({ kind: 'setClipFades', clipId: cmd.clipId, fades: prev });
      fades.set(cmd.clipId, cmd.fades);
    } else if (cmd.kind === 'setClipAudio') {
      const prev = audio.get(cmd.clipId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setClipAudio', clipId: cmd.clipId, ...prev });
      audio.set(cmd.clipId, { volume: cmd.volume, duckOthers: cmd.duckOthers });
    } else if (cmd.kind === 'setSpeed') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift(speedCommand(cmd.clipId, s));
      state.set(cmd.clipId, {
        ...s,
        speed: cmd.speed,
        duration:
          (cmd.speed === 1 ? undefined : cmd.duration) ??
          speedDuration(s.sourceIn, s.sourceOut, cmd.speed, before.timebase),
      });
    } else if (cmd.kind === 'setEmbeddedAudio') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift({ kind: cmd.kind, clipId: cmd.clipId, enabled: s.embeddedAudio });
      state.set(cmd.clipId, { ...s, embeddedAudio: cmd.enabled });
    } else if (cmd.kind === 'setLink') {
      const byLink = new Map<string | null, string[]>();
      for (const clipId of cmd.clipIds) {
        const s = state.get(clipId);
        if (!s) return null;
        byLink.set(s.linkId, [...(byLink.get(s.linkId) ?? []), clipId]);
        state.set(clipId, { ...s, linkId: cmd.linkId });
      }
      inverse.unshift(
        ...[...byLink].map(([linkId, clipIds]) => ({ kind: 'setLink' as const, clipIds, linkId })),
      );
    } else if (cmd.kind === 'shiftClips') {
      for (const clipId of cmd.clipIds) {
        const s = state.get(clipId);
        if (!s) return null;
        const clip = clipsById.get(clipId);
        if (clip && isCaptionClip(clip)) genericCaptionEdit = true;
        state.set(clipId, { ...s, at: addRationalTime(s.at, cmd.delta) });
      }
      const { ticks, rateNumerator, rateDenominator } = cmd.delta;
      inverse.unshift({
        kind: 'shiftClips',
        clipIds: cmd.clipIds,
        delta: createRationalTime(-BigInt(ticks), rateNumerator, rateDenominator),
      });
    } else if (cmd.kind === 'setCaptionStyle') {
      const prev = captionTracks.get(cmd.trackId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setCaptionStyle', trackId: cmd.trackId, style: prev.style });
      captionTracks.set(cmd.trackId, { ...prev, style: cmd.style });
    } else if (cmd.kind === 'setCaptions') {
      if (genericCaptionEdit) return null;
      const prev = captionTracks.get(cmd.trackId);
      inverse.unshift(
        prev
          ? {
              kind: 'setCaptions',
              trackId: cmd.trackId,
              cues: [...prev.cues.values()],
              style: prev.style,
            }
          : { kind: 'removeTrack', trackId: cmd.trackId },
      );
      captionTracks.set(cmd.trackId, {
        style: cmd.style,
        cues: new Map(cmd.cues.map((cue) => [cue.clipId, cue])),
      });
    } else if (cmd.kind === 'setCaption') {
      const track = captionTracks.get(cmd.trackId);
      if (!track || genericCaptionEdit) return null;
      const prev = track.cues.get(cmd.cue.clipId);
      inverse.unshift(
        prev
          ? { kind: 'setCaption', trackId: cmd.trackId, cue: prev }
          : { kind: 'removeClip', clipId: cmd.cue.clipId },
      );
      track.cues.set(cmd.cue.clipId, cmd.cue);
    } else if (cmd.kind === 'removeClip') {
      const entry = [...captionTracks].find(([, track]) => track.cues.has(cmd.clipId));
      if (!entry || genericCaptionEdit) return null;
      const [trackId, track] = entry;
      inverse.unshift({ kind: 'setCaption', trackId, cue: track.cues.get(cmd.clipId)! });
      track.cues.delete(cmd.clipId);
      state.delete(cmd.clipId);
    } else if (cmd.kind === 'insertClip') {
      if (state.has(cmd.clipId)) return null;
      inverse.unshift({ kind: 'removeClip', clipId: cmd.clipId });
      state.set(cmd.clipId, {
        trackId: cmd.trackId,
        at: cmd.at,
        sourceIn: cmd.sourceIn,
        sourceOut: cmd.sourceOut,
        speed: 1,
        duration: subtractRationalTime(cmd.sourceOut, cmd.sourceIn),
        linkId: cmd.linkId ?? null,
        embeddedAudio: cmd.embeddedAudio !== false,
      });
      framing.set(cmd.clipId, null);
      keyframes.set(cmd.clipId, []);
      masks.set(cmd.clipId, []);
      shapes.set(cmd.clipId, null);
      looks.set(cmd.clipId, null);
      blends.set(cmd.clipId, null);
      fades.set(cmd.clipId, null);
      audio.set(cmd.clipId, { volume: 100, duckOthers: null });
    } else if (cmd.kind === 'setTrack') {
      const prev = trackState.get(cmd.trackId);
      if (!prev) return null;
      const undo: {
        kind: 'setTrack';
        trackId: string;
        locked?: boolean;
        muted?: boolean;
        hidden?: boolean;
      } = {
        kind: 'setTrack',
        trackId: cmd.trackId,
      };
      const next = { ...prev };
      for (const flag of ['locked', 'muted', 'hidden'] as const) {
        const value = cmd[flag];
        if (value === undefined) continue;
        undo[flag] = prev[flag];
        next[flag] = value;
      }
      inverse.unshift(undo);
      trackState.set(cmd.trackId, next);
    } else if (cmd.kind === 'setMarkers') {
      const changed = cmd.markers.flatMap(({ markerId }) => markers.get(markerId) ?? []);
      const added = cmd.markers.filter(({ markerId }) => !markers.has(markerId));
      inverse.unshift(
        ...(added.length > 1
          ? [
              {
                kind: 'removeMarkers' as const,
                markerIds: [...new Set(added.map(({ markerId }) => markerId))],
              },
            ]
          : added.map(({ markerId }) => ({ kind: 'removeMarker' as const, markerId }))),
        ...(changed.length ? [{ kind: 'setMarkers' as const, markers: changed }] : []),
      );
      for (const marker of cmd.markers) markers.set(marker.markerId, marker);
    } else if (cmd.kind === 'removeMarkers') {
      const prev = cmd.markerIds.flatMap((markerId) => markers.get(markerId) ?? []);
      if (prev.length !== cmd.markerIds.length) return null;
      inverse.unshift({ kind: 'setMarkers', markers: prev });
      for (const markerId of cmd.markerIds) markers.delete(markerId);
    } else if (cmd.kind === 'removeMarker') {
      const prev = markers.get(cmd.markerId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setMarkers', markers: [prev] });
      markers.delete(cmd.markerId);
    } else if (cmd.kind === 'setStage') {
      inverse.unshift({ kind: 'setStage', width: stage.width, height: stage.height });
      stage = { width: cmd.width, height: cmd.height };
    } else if (cmd.kind === 'trim') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift(
        {
          kind: 'trim',
          clipId: cmd.clipId,
          sourceIn: s.sourceIn,
          sourceOut: s.sourceOut,
        },
        // A piece of a split clip can be a frame longer or shorter than its source suggests.
        ...(s.speed === 1 ? [] : [speedCommand(cmd.clipId, s)]),
      );
      state.set(cmd.clipId, {
        ...s,
        sourceIn: cmd.sourceIn,
        sourceOut: cmd.sourceOut,
        duration: speedDuration(cmd.sourceIn, cmd.sourceOut, s.speed, before.timebase),
      });
    } else if (cmd.kind === 'move') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift({ kind: 'move', clipId: cmd.clipId, trackId: s.trackId, at: s.at });
      state.set(cmd.clipId, { ...s, trackId: cmd.trackId, at: cmd.at });
    } else if (cmd.kind === 'split') {
      const s = state.get(cmd.clipId);
      if (!s || state.has(cmd.newClipId)) return null;
      const offset = subtractRationalTime(cmd.at, s.at);
      const splitSource = sourceTimeAtOffset(s.sourceIn, offset, s.speed, before.timebase);
      inverse.unshift({ kind: 'join', clipId: cmd.clipId, nextClipId: cmd.newClipId });
      state.set(cmd.clipId, { ...s, sourceOut: splitSource, duration: offset });
      state.set(cmd.newClipId, {
        ...s,
        at: cmd.at,
        sourceIn: splitSource,
        duration: subtractRationalTime(s.duration, offset),
        linkId: null,
      });
      // As `split` leaves them: each piece keeps the fade at its outer end.
      const whole = fades.get(cmd.clipId);
      fades.set(cmd.clipId, whole?.inMs ? { inMs: whole.inMs, outMs: 0 } : null);
      fades.set(cmd.newClipId, whole?.outMs ? { inMs: 0, outMs: whole.outMs } : null);
      looks.set(cmd.newClipId, looks.get(cmd.clipId) ?? null);
      blends.set(cmd.newClipId, blends.get(cmd.clipId) ?? null);
    } else if (cmd.kind === 'join') {
      const a = state.get(cmd.clipId);
      const b = state.get(cmd.nextClipId);
      if (!a || !b) return null;
      inverse.unshift(
        { kind: 'split', clipId: cmd.clipId, at: b.at, newClipId: cmd.nextClipId },
        ...(b.linkId
          ? [{ kind: 'setLink' as const, clipIds: [cmd.nextClipId], linkId: b.linkId }]
          : []),
      );
      state.set(cmd.clipId, {
        ...a,
        sourceOut: b.sourceOut,
        duration: addRationalTime(a.duration, b.duration),
      });
      const inMs = fades.get(cmd.clipId)?.inMs ?? 0;
      const outMs = fades.get(cmd.nextClipId)?.outMs ?? 0;
      fades.set(cmd.clipId, inMs || outMs ? { inMs, outMs } : null);
      state.delete(cmd.nextClipId);
    } else {
      return null;
    }
    if ('clipId' in cmd && cmd.kind !== 'removeClip') {
      const clip = clipsById.get(cmd.clipId);
      if (clip && isCaptionClip(clip)) genericCaptionEdit = true;
    }
  }
  return inverse;
}
