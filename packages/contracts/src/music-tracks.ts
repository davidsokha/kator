/**
 * CC0 music tracks that come with Kator. The files, their makers and licences are listed in
 * apps/server/assets/music/PROVENANCE.md. A project keeps the ID in its media name, so do not
 * reuse an ID for another track.
 */
export const MUSIC_TRACK_GROUPS = [
  'chill',
  'calm',
  'acoustic',
  'cinematic',
  'ambient',
  'upbeat',
] as const;
export type MusicTrackGroup = (typeof MUSIC_TRACK_GROUPS)[number];

export const MUSIC_TRACKS = [
  { id: 'chill-lofi', group: 'chill', seconds: 118.4 },
  { id: 'lofi-hip-hop', group: 'chill', seconds: 146.3 },
  { id: 'snowfall', group: 'calm', seconds: 60.8 },
  { id: 'meadow-thoughts', group: 'calm', seconds: 149.8 },
  { id: 'next-to-you', group: 'calm', seconds: 83.6 },
  { id: 'apple-cider', group: 'acoustic', seconds: 195.9 },
  { id: 'town-theme', group: 'acoustic', seconds: 97.5 },
  { id: 'field-of-dreams', group: 'cinematic', seconds: 82.8 },
  { id: 'battle-theme', group: 'cinematic', seconds: 95.9 },
  { id: 'loading-screen', group: 'ambient', seconds: 20.7 },
  { id: 'crystal-cave', group: 'ambient', seconds: 49.6 },
  { id: 'tragic-ambient', group: 'ambient', seconds: 95.8 },
  { id: 'menu-music', group: 'upbeat', seconds: 47.8 },
  { id: 'awake', group: 'upbeat', seconds: 57.4 },
] as const satisfies readonly {
  readonly id: string;
  readonly group: MusicTrackGroup;
  readonly seconds: number;
}[];

export type MusicTrackId = (typeof MUSIC_TRACKS)[number]['id'];

export function isMusicTrackId(value: unknown): value is MusicTrackId {
  return MUSIC_TRACKS.some((track) => track.id === value);
}
