import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MUSIC_TRACKS } from '@kator/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import {
  keepMusicTrack,
  keptMusicTrack,
  libraryMusicId,
  libraryMusicMediaId,
  listMusicTracks,
  musicTrackFile,
} from './music-tracks.js';

describe('music tracks', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('ships every declared track with a non-empty bundled Ogg file and no orphans', () => {
    const dir = path.dirname(musicTrackFile(MUSIC_TRACKS[0].id));
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.ogg'));
    expect(files.sort()).toEqual(MUSIC_TRACKS.map(({ id }) => `${id}.ogg`).sort());
    for (const track of MUSIC_TRACKS) {
      const file = musicTrackFile(track.id);
      expect(fs.existsSync(file)).toBe(true);
      expect(fs.statSync(file).size).toBeGreaterThan(0);
    }
  });

  it('lists tracks with project-grid sourceOutTicks and round-trips media IDs', () => {
    const listed = listMusicTracks({ rateNumerator: 30, rateDenominator: 1 });
    expect(listed.tracks).toHaveLength(MUSIC_TRACKS.length);
    for (const item of listed.tracks) {
      const id = libraryMusicId(item.mediaId);
      expect(id).not.toBeNull();
      expect(libraryMusicMediaId(id!)).toBe(item.mediaId);
      expect(Number(item.sourceOutTicks)).toBeGreaterThan(0);
    }
    expect(libraryMusicId('music-does-not-exist')).toBeNull();
    expect(libraryMusicId('sound-pop')).toBeNull();
  });

  it('converts a bundled track once into project media as WAV', async () => {
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-music-'));
    dirs.push(mediaDir);
    const first = await keepMusicTrack('loading-screen', mediaDir);
    expect(first).toBe(keptMusicTrack('loading-screen', mediaDir));
    expect(fs.existsSync(first)).toBe(true);
    expect(fs.statSync(first).size).toBeGreaterThan(10_000);
    const second = await keepMusicTrack('loading-screen', mediaDir);
    expect(second).toBe(first);
  });
});
