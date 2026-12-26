import type { EditCommand } from '@kator/contracts';
import { isCaptionClip } from './captions.js';
import {
  clipSpeed,
  clipTimelineDuration,
  type ParsedClip,
  type ParsedFilmDocument,
  type ParsedTrack,
} from './film.js';
import { addRationalTime, compareRationalTime, subtractRationalTime } from './timing.js';

/**
 * Linked clips and separated sound. A video placed on the timeline is two clips: the picture,
 * with its own sound turned off, and an audio clip that plays the same source. A shared link ID
 * keeps them together while editing; unlinking only drops the ID, so each keeps what it plays.
 */
export const LINK_ATTR = 'data-kator-link';
/** `off` on a video clip whose own sound is not played. */
export const EMBEDDED_AUDIO_ATTR = 'data-kator-audio';

export function clipLinkId(clip: Pick<ParsedClip, 'attrs'>): string | null {
  const raw = clip.attrs[LINK_ATTR];
  return typeof raw === 'string' && raw ? raw : null;
}

/** False for a video clip whose own sound is turned off. */
export function clipPlaysEmbeddedAudio(clip: Pick<ParsedClip, 'attrs'>): boolean {
  return clip.attrs[EMBEDDED_AUDIO_ATTR] !== 'off';
}

type LinkTrack = Pick<ParsedTrack, 'id' | 'clips'>;

function linkedPartners(tracks: readonly LinkTrack[], clip: ParsedClip): ParsedClip[] {
  const linkId = clipLinkId(clip);
  if (!linkId) return [];
  return tracks.flatMap((track) =>
    track.clips.filter((other) => other.id !== clip.id && clipLinkId(other) === linkId),
  );
}

export interface FoldedSound {
  readonly clip: ParsedClip;
  readonly track: ParsedTrack;
}

/**
 * Pairs each picture with the linked audio clip that plays exactly the same source at the same
 * time. Preview and export play such a pair as one clip, with the audio clip's level and track,
 * so separating the sound changes neither its sync nor how it is read. An audio clip that was
 * moved, trimmed or unlinked is not in the result and is mixed on its own.
 */
export function foldLinkedAudio(doc: ParsedFilmDocument): ReadonlyMap<string, FoldedSound> {
  const audio = new Map<string, FoldedSound[]>();
  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      const linkId = clip.tag === 'audio' && !clip.disabled ? clipLinkId(clip) : null;
      if (!linkId) continue;
      const list = audio.get(linkId);
      if (list) list.push({ clip, track });
      else audio.set(linkId, [{ clip, track }]);
    }
  }
  const folded = new Map<string, FoldedSound>();
  if (!audio.size) return folded;
  const used = new Set<string>();
  for (const track of doc.tracks) {
    if (track.attrs['hidden'] !== undefined) continue;
    for (const clip of track.clips) {
      if (clip.tag !== 'video' || clip.disabled || clipPlaysEmbeddedAudio(clip)) continue;
      const linkId = clipLinkId(clip);
      const match = (linkId ? audio.get(linkId) : undefined)?.find(
        (sound) => !used.has(sound.clip.id) && playsSameSource(clip, sound.clip),
      );
      if (!match) continue;
      used.add(match.clip.id);
      folded.set(clip.id, match);
    }
  }
  return folded;
}

function playsSameSource(a: ParsedClip, b: ParsedClip): boolean {
  return (
    a.sourcePath === b.sourcePath &&
    compareRationalTime(a.at, b.at) === 0 &&
    compareRationalTime(a.sourceIn, b.sourceIn) === 0 &&
    compareRationalTime(a.sourceOut, b.sourceOut) === 0 &&
    clipSpeed(a) === clipSpeed(b) &&
    compareRationalTime(clipTimelineDuration(a), clipTimelineDuration(b)) === 0
  );
}

function freshId(tracks: readonly LinkTrack[], base: string, reserved: ReadonlySet<string>) {
  const taken = new Set([
    ...reserved,
    ...tracks.flatMap((track) =>
      track.clips.flatMap((clip) => [clip.id, clipLinkId(clip) ?? clip.id]),
    ),
  ]);
  const stem = base.slice(0, 56);
  for (let n = 2; ; n += 1) {
    const id = `${stem}-${String(n)}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * The same change for the clips linked to the one a command names, so an agent that edits a
 * picture does not leave its sound behind. The editor sends every command itself and does not use
 * this. `explicit` holds `kind:clipId` for each clip the batch names: a partner the batch already
 * edits that way is left to it. Moving and shifting count as the same edit.
 */
export function linkedCommands(
  tracks: readonly LinkTrack[],
  cmd: EditCommand,
  explicit: ReadonlySet<string>,
  reservedIds: ReadonlySet<string>,
): EditCommand[] {
  const placed = (id: string) => explicit.has(`move:${id}`) || explicit.has(`shiftClips:${id}`);
  if (cmd.kind === 'shiftClips') {
    const named = new Set(cmd.clipIds);
    const clipIds = new Set(
      tracks
        .flatMap((track) => track.clips.filter((clip) => named.has(clip.id)))
        .flatMap((clip) => linkedPartners(tracks, clip))
        .map((partner) => partner.id)
        .filter((id) => !placed(id)),
    );
    return clipIds.size ? [{ kind: 'shiftClips', clipIds: [...clipIds], delta: cmd.delta }] : [];
  }
  if (
    cmd.kind !== 'move' &&
    cmd.kind !== 'trim' &&
    cmd.kind !== 'split' &&
    cmd.kind !== 'join' &&
    cmd.kind !== 'removeClip' &&
    cmd.kind !== 'setSpeed'
  ) {
    return [];
  }
  const all = tracks.flatMap((track) => track.clips.map((clip) => ({ clip, trackId: track.id })));
  const clip = all.find((entry) => entry.clip.id === cmd.clipId)?.clip;
  if (!clip || isCaptionClip(clip)) return [];
  const partners = linkedPartners(tracks, clip).filter((partner) =>
    cmd.kind === 'move' ? !placed(partner.id) : !explicit.has(`${cmd.kind}:${partner.id}`),
  );
  if (!partners.length) return [];
  const trackOf = (id: string) => all.find((entry) => entry.clip.id === id)!.trackId;

  switch (cmd.kind) {
    case 'removeClip':
      return partners.map((partner) => ({ kind: 'removeClip', clipId: partner.id }));
    case 'move': {
      const delta = subtractRationalTime(cmd.at, clip.at);
      return partners.map((partner) => ({
        kind: 'move',
        clipId: partner.id,
        trackId: trackOf(partner.id),
        at: addRationalTime(partner.at, delta),
      }));
    }
    case 'trim': {
      const inDelta = subtractRationalTime(cmd.sourceIn, clip.sourceIn);
      const outDelta = subtractRationalTime(cmd.sourceOut, clip.sourceOut);
      return partners.map((partner) => ({
        kind: 'trim',
        clipId: partner.id,
        sourceIn: addRationalTime(partner.sourceIn, inDelta),
        sourceOut: addRationalTime(partner.sourceOut, outDelta),
      }));
    }
    case 'setSpeed':
      return partners
        .filter((partner) => partner.tag === 'video' || partner.tag === 'audio')
        .map((partner) => ({ kind: 'setSpeed', clipId: partner.id, speed: cmd.speed }));
    case 'split': {
      const reserved = new Set([...reservedIds, cmd.newClipId]);
      const splits: EditCommand[] = [];
      const second = [cmd.newClipId];
      for (const partner of partners) {
        const end = addRationalTime(partner.at, clipTimelineDuration(partner));
        if (compareRationalTime(cmd.at, partner.at) <= 0 || compareRationalTime(cmd.at, end) >= 0) {
          continue;
        }
        const newClipId = freshId(tracks, partner.id, reserved);
        reserved.add(newClipId);
        second.push(newClipId);
        splits.push({ kind: 'split', clipId: partner.id, at: cmd.at, newClipId });
      }
      return splits.length
        ? [
            ...splits,
            {
              kind: 'setLink',
              clipIds: second,
              linkId: freshId(tracks, clipLinkId(clip) ?? 'link', reserved),
            },
          ]
        : [];
    }
    case 'join': {
      const next = all.find((entry) => entry.clip.id === cmd.nextClipId)?.clip;
      const nextPartners = next ? linkedPartners(tracks, next) : [];
      return partners.flatMap((partner) => {
        const end = addRationalTime(partner.at, clipTimelineDuration(partner));
        const follower = nextPartners.find(
          (other) =>
            trackOf(other.id) === trackOf(partner.id) && compareRationalTime(other.at, end) === 0,
        );
        return follower
          ? [{ kind: 'join' as const, clipId: partner.id, nextClipId: follower.id }]
          : [];
      });
    }
  }
}
