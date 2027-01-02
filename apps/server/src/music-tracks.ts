import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MUSIC_TRACKS, isMusicTrackId, type MusicTrackId } from '@kator/contracts';
import { sha256FileContents } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';

const run = promisify(execFile);
const TIMEOUT_MS = 60_000;

/** Folder in the project's own media that keeps the music tracks a project uses. */
export const PROJECT_MUSIC_DIR = 'music';

const MEDIA_ID_PREFIX = 'music-';

/** The media ID an agent uses to put a library music track on the timeline. */
export const libraryMusicMediaId = (id: MusicTrackId) => `${MEDIA_ID_PREFIX}${id}`;

export function libraryMusicId(mediaId: string): MusicTrackId | null {
  if (!mediaId.startsWith(MEDIA_ID_PREFIX)) return null;
  const id = mediaId.slice(MEDIA_ID_PREFIX.length);
  return isMusicTrackId(id) ? id : null;
}

/** The bundled music library, with the longest `sourceOut` of each on the project's grid. */
export function listMusicTracks(timebase: {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}) {
  const fps = timebase.rateNumerator / timebase.rateDenominator;
  return {
    timebase,
    tracks: MUSIC_TRACKS.map(({ id, group, seconds }) => ({
      mediaId: libraryMusicMediaId(id),
      group,
      seconds,
      // The listed length is rounded, so stay under it.
      sourceOutTicks: String(Math.max(1, Math.floor((seconds - 0.005) * fps))),
    })),
    note: 'Insert one with insertClip on an audio track, sourceIn 0 and a sourceOut up to sourceOutTicks. It joins the project with the edit.',
  };
}

/** The bundled file; `src` and `dist` sit beside `assets` in the source tree and the package. */
export function musicTrackFile(id: MusicTrackId): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', 'assets', 'music', `${id}.ogg`);
}

/** Where a project keeps its copy of a bundled music track, whether or not it has one yet. */
export function keptMusicTrack(id: MusicTrackId, mediaDir: string): string {
  const hash = sha256FileContents(musicTrackFile(id));
  return path.join(mediaDir, PROJECT_MUSIC_DIR, `${hash}.wav`);
}

/**
 * Keeps a bundled music track in the project's own media as WAV, a format projects accept, and
 * returns its path. Projects never point into the installed app, which an update replaces. The
 * same track is stored once, under the hash of the bundled file.
 */
export async function keepMusicTrack(id: MusicTrackId, mediaDir: string): Promise<string> {
  const source = musicTrackFile(id);
  const kept = keptMusicTrack(id, mediaDir);
  const dir = path.dirname(kept);
  if (fs.existsSync(kept)) return kept;
  fs.mkdirSync(dir, { recursive: true });
  const work = fs.mkdtempSync(path.join(dir, '.adding-'));
  try {
    const target = path.join(work, 'music.wav');
    const args = [
      ...['-v', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', '-i', source],
      ...['-map', '0:a:0', '-map_metadata', '-1', '-fflags', '+bitexact'],
      ...['-c:a', 'pcm_s16le', '-f', 'wav', target],
    ];
    await run(resolveRuntimeTool('ffmpeg'), args, { timeout: TIMEOUT_MS });
    fs.renameSync(target, kept);
    return kept;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
