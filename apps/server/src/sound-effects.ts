import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { SoundEffectId } from '@kator/contracts';
import { sha256FileContents } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';

const run = promisify(execFile);
const TIMEOUT_MS = 30_000;

/** Folder in the project's runtime directory that keeps the sound effects a project uses. */
export const PROJECT_SOUNDS_DIR = 'sound-effects';

/** The bundled file; `src` and `dist` sit beside `assets` in the source tree and the package. */
export function soundEffectFile(id: SoundEffectId): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', 'assets', 'sound-effects', `${id}.ogg`);
}

/**
 * Keeps a bundled sound in the project's runtime folder as WAV, a format projects accept, and
 * returns its path. Projects never point into the installed app, which an update replaces. The
 * same sound is stored once, under the hash of the bundled file.
 */
export async function keepSoundEffect(id: SoundEffectId, runtimeDir: string): Promise<string> {
  const source = soundEffectFile(id);
  const dir = path.join(runtimeDir, PROJECT_SOUNDS_DIR);
  const kept = path.join(dir, `${sha256FileContents(source)}.wav`);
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
