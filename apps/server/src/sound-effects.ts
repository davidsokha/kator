import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SOUND_EFFECTS, isSoundEffectId, type SoundEffectId } from '@kator/contracts';
import { sha256FileContents } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';

const run = promisify(execFile);
const TIMEOUT_MS = 30_000;

/** Folder in the project's runtime directory that keeps the sound effects a project uses. */
export const PROJECT_SOUNDS_DIR = 'sound-effects';

const MEDIA_ID_PREFIX = 'sound-';

/** The media ID an agent uses to put a library sound on the timeline. */
export const librarySoundMediaId = (id: SoundEffectId) => `${MEDIA_ID_PREFIX}${id}`;

export function librarySoundId(mediaId: string): SoundEffectId | null {
  if (!mediaId.startsWith(MEDIA_ID_PREFIX)) return null;
  const id = mediaId.slice(MEDIA_ID_PREFIX.length);
  return isSoundEffectId(id) ? id : null;
}

/** `list_sound_effects`: the library, with the longest `sourceOut` of each on the project's grid. */
export function listSoundEffects(timebase: {
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}) {
  const fps = timebase.rateNumerator / timebase.rateDenominator;
  return {
    timebase,
    sounds: SOUND_EFFECTS.map(({ id, group, seconds }) => ({
      mediaId: librarySoundMediaId(id),
      group,
      seconds,
      // The listed length is rounded, so stay under it.
      sourceOutTicks: String(Math.max(1, Math.floor((seconds - 0.005) * fps))),
    })),
    note: 'Insert one with insertClip on an audio track, sourceIn 0 and a sourceOut up to sourceOutTicks. It joins the project with the edit.',
  };
}

/** The bundled file; `src` and `dist` sit beside `assets` in the source tree and the package. */
export function soundEffectFile(id: SoundEffectId): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', 'assets', 'sound-effects', `${id}.ogg`);
}

/** Where a project keeps its copy of a bundled sound, whether or not it has one yet. */
export function keptSoundEffect(id: SoundEffectId, runtimeDir: string): string {
  const hash = sha256FileContents(soundEffectFile(id));
  return path.join(runtimeDir, PROJECT_SOUNDS_DIR, `${hash}.wav`);
}

/**
 * Keeps a bundled sound in the project's runtime folder as WAV, a format projects accept, and
 * returns its path. Projects never point into the installed app, which an update replaces. The
 * same sound is stored once, under the hash of the bundled file.
 */
export async function keepSoundEffect(id: SoundEffectId, runtimeDir: string): Promise<string> {
  const source = soundEffectFile(id);
  const kept = keptSoundEffect(id, runtimeDir);
  const dir = path.dirname(kept);
  if (fs.existsSync(kept)) return kept;
  fs.mkdirSync(dir, { recursive: true });
  const work = fs.mkdtempSync(path.join(dir, '.adding-'));
  try {
    const target = path.join(work, 'sound.wav');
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
