import type { CaptionCue, EditCommand, RationalTime } from '@kator/contracts';
import { captionTrackStyle, clipToCaptionCue, isCaptionClip, isCaptionTrack } from './captions.js';
import type { ParsedFilmDocument } from './film.js';
import { clipDuckOthers, clipFraming, clipMasks, clipVolume } from './reel.js';
import { addRationalTime, subtractRationalTime } from './timing.js';

interface ClipPlacement {
  readonly trackId: string;
  readonly at: RationalTime;
  readonly sourceIn: RationalTime;
  readonly sourceOut: RationalTime;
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
  const state = new Map<string, ClipPlacement>();
  for (const track of before.tracks) {
    for (const clip of track.clips) {
      state.set(clip.id, {
        trackId: track.id,
        at: clip.at,
        sourceIn: clip.sourceIn,
        sourceOut: clip.sourceOut,
      });
    }
  }

  const inverse: EditCommand[] = [];
  let stage = { width: before.width, height: before.height };
  const trackState = new Map(
    before.tracks.map((track) => [
      track.id,
      {
        locked: track.locked,
        muted: track.attrs['muted'] === true,
        hidden: track.attrs['hidden'] === true,
      },
    ]),
  );
  const clipsById = new Map(before.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const framing = new Map([...clipsById].map(([id, clip]) => [id, clipFraming(clip)]));
  const masks = new Map([...clipsById].map(([id, clip]) => [id, clipMasks(clip)]));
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
      framing.set(cmd.clipId, cmd.framing);
    } else if (cmd.kind === 'setMasks') {
      const prev = masks.get(cmd.clipId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setMasks', clipId: cmd.clipId, masks: prev });
      masks.set(cmd.clipId, [...cmd.masks]);
    } else if (cmd.kind === 'setClipAudio') {
      const prev = audio.get(cmd.clipId);
      if (!prev) return null;
      inverse.unshift({ kind: 'setClipAudio', clipId: cmd.clipId, ...prev });
      audio.set(cmd.clipId, { volume: cmd.volume, duckOthers: cmd.duckOthers });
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
      });
      framing.set(cmd.clipId, null);
      masks.set(cmd.clipId, []);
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
    } else if (cmd.kind === 'setStage') {
      inverse.unshift({ kind: 'setStage', width: stage.width, height: stage.height });
      stage = { width: cmd.width, height: cmd.height };
    } else if (cmd.kind === 'trim') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift({
        kind: 'trim',
        clipId: cmd.clipId,
        sourceIn: s.sourceIn,
        sourceOut: s.sourceOut,
      });
      state.set(cmd.clipId, { ...s, sourceIn: cmd.sourceIn, sourceOut: cmd.sourceOut });
    } else if (cmd.kind === 'move') {
      const s = state.get(cmd.clipId);
      if (!s) return null;
      inverse.unshift({ kind: 'move', clipId: cmd.clipId, trackId: s.trackId, at: s.at });
      state.set(cmd.clipId, { ...s, trackId: cmd.trackId, at: cmd.at });
    } else if (cmd.kind === 'split') {
      const s = state.get(cmd.clipId);
      if (!s || state.has(cmd.newClipId)) return null;
      const splitSource = addRationalTime(s.sourceIn, subtractRationalTime(cmd.at, s.at));
      inverse.unshift({ kind: 'join', clipId: cmd.clipId, nextClipId: cmd.newClipId });
      state.set(cmd.clipId, { ...s, sourceOut: splitSource });
      state.set(cmd.newClipId, {
        trackId: s.trackId,
        at: cmd.at,
        sourceIn: splitSource,
        sourceOut: s.sourceOut,
      });
    } else if (cmd.kind === 'join') {
      const a = state.get(cmd.clipId);
      const b = state.get(cmd.nextClipId);
      if (!a || !b) return null;
      inverse.unshift({ kind: 'split', clipId: cmd.clipId, at: b.at, newClipId: cmd.nextClipId });
      state.set(cmd.clipId, { ...a, sourceOut: b.sourceOut });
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
