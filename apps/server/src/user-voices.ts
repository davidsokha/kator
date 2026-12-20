import { inspectSpeech } from './speech-quality.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { UserVoicePreset } from '@kator/contracts';
import { resolveRuntimeTool, SELF_CONTAINED_FORMATS } from './runtime-tools.js';
import { validateWavBuffer } from './tts-generation.js';

export const USER_VOICE_ID_PATTERN = /^uv-[a-f0-9]{12}$/;
export const MAX_USER_VOICE_BYTES = 10 * 1024 * 1024;
export const MIN_USER_VOICE_DURATION_MS = 1_000;
export const MAX_USER_VOICE_DURATION_MS = 30_000;

export class UserVoiceError extends Error {
  override readonly name = 'UserVoiceError';
  readonly code:
    | 'TTS_REFERENCE_UNAUTHORIZED'
    | 'USER_VOICE_INVALID_INPUT'
    | 'USER_VOICE_TOO_LARGE'
    | 'USER_VOICE_DURATION_OUT_OF_RANGE'
    | 'USER_VOICE_TRANSCODE_FAILED';
  readonly statusCode: number;

  constructor(code: UserVoiceError['code'], statusCode: number, message: string = code) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ResolvedUserVoicePreset {
  readonly preset: UserVoicePreset;
  readonly audioPath: string;
  readonly referenceText: string;
  readonly authorized: true;
  readonly pitchRatio: number;
}

function voicesDir(stateDir: string): string {
  return path.join(stateDir, 'my-voices');
}

function indexPath(stateDir: string): string {
  return path.join(voicesDir(stateDir), 'index.json');
}

function wavPathFor(stateDir: string, voiceId: string): string {
  if (!USER_VOICE_ID_PATTERN.test(voiceId)) {
    throw new UserVoiceError('USER_VOICE_INVALID_INPUT', 400, 'Invalid voice ID');
  }
  return path.join(voicesDir(stateDir), `${voiceId}.wav`);
}

async function readIndex(stateDir: string): Promise<UserVoicePreset[]> {
  const file = indexPath(stateDir);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = await fsp.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is UserVoicePreset =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as UserVoicePreset).id === 'string' &&
        USER_VOICE_ID_PATTERN.test((item as UserVoicePreset).id) &&
        (item as UserVoicePreset).authorized === true &&
        (item as UserVoicePreset).provenance === 'user-local-voice',
    );
  } catch {
    return [];
  }
}

async function writeIndexAtomic(
  stateDir: string,
  presets: readonly UserVoicePreset[],
): Promise<void> {
  const dir = voicesDir(stateDir);
  await fsp.mkdir(dir, { recursive: true });
  const target = indexPath(stateDir);
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  await fsp.writeFile(tmp, JSON.stringify(presets, null, 2), 'utf8');
  await fsp.rename(tmp, target);
}

async function transcodeToReferenceWav(
  inputPath: string,
  outputPath: string,
  clean = false,
): Promise<void> {
  const ffmpeg = resolveRuntimeTool('ffmpeg') ?? 'ffmpeg';
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        SELF_CONTAINED_FORMATS,
        '-i',
        inputPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '24000',
        '-af',
        clean
          ? 'highpass=f=75,afftdn=nf=-40:nr=22:tn=1,agate=threshold=0.015:ratio=3:attack=3:release=90'
          : 'silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse,silenceremove=start_periods=1:start_threshold=-45dB:detection=peak,areverse',
        '-c:a',
        'pcm_s16le',
        outputPath,
      ],
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', () => reject(new UserVoiceError('USER_VOICE_TRANSCODE_FAILED', 422)));
    child.once('close', (code) => {
      if (code === 0) resolve();
      else
        reject(
          new UserVoiceError(
            'USER_VOICE_TRANSCODE_FAILED',
            422,
            stderr.slice(-200) || 'transcode failed',
          ),
        );
    });
  });
}

export async function listUserVoicePresets(stateDir: string): Promise<readonly UserVoicePreset[]> {
  const items = await readIndex(stateDir);
  const available: UserVoicePreset[] = [];
  for (const item of items) {
    const file = wavPathFor(stateDir, item.id);
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile() || stat.size > MAX_USER_VOICE_BYTES) continue;
      const wav = await fsp.readFile(file);
      const info = validateWavBuffer(wav);
      const { issue } = inspectSpeech(wav, info.sampleRate, item.referenceText.length);
      const pace = (item.referenceText.replace(/\s/g, '').length * 1000) / info.durationMs;
      const assessment =
        issue === 'clipped'
          ? 'Clipping detected'
          : issue === 'silent'
            ? 'Too quiet'
            : issue === 'tone'
              ? 'Persistent tone'
              : issue === 'repetition'
                ? 'Check recording'
                : info.durationMs < 3000
                  ? 'Try a longer clip'
                  : pace > 20 || pace < 5
                    ? 'Check pace and transcript'
                    : 'Levels checked';
      available.push({ ...item, assessment });
    } catch {
      continue;
    }
  }
  return available;
}

export async function resolveUserVoicePreset(
  voiceId: string,
  stateDir: string,
): Promise<ResolvedUserVoicePreset | null> {
  if (!USER_VOICE_ID_PATTERN.test(voiceId)) return null;
  const items = await readIndex(stateDir);
  const preset = items.find((item) => item.id === voiceId);
  if (!preset) return null;
  const audioPath = wavPathFor(stateDir, voiceId);
  if (!fs.existsSync(audioPath)) return null;
  return {
    preset,
    audioPath,
    referenceText: preset.referenceText,
    authorized: true,
    pitchRatio: preset.pitchRatio,
  };
}

// Presets are immutable. Keep preview audio untouched and reuse one cleaned prompt
// per preset so the persistent worker can also reuse its audio features.
function promptPath(source: string) {
  return source + '.prompt-v1.wav';
}

export async function resolveUserVoiceForSynthesis(
  voiceId: string,
  stateDir: string,
): Promise<ResolvedUserVoicePreset | null> {
  const original = await resolveUserVoicePreset(voiceId, stateDir);
  if (!original) return null;
  const target = promptPath(original.audioPath);
  const temp = target + '.' + randomBytes(8).toString('hex') + '.wav';
  try {
    const source = await fsp.stat(original.audioPath);
    const cached = await fsp.lstat(target).catch(() => null);
    if (cached?.isFile() && cached.mtimeMs >= source.mtimeMs) {
      validateWavBuffer(await fsp.readFile(target));
    } else {
      await transcodeToReferenceWav(original.audioPath, temp, true);
      const data = await fsp.readFile(temp);
      const info = validateWavBuffer(data);
      // Avoid attenuating quiet recordings into an unusable conditioning signal.
      const start = data.indexOf('data') + 8;
      let peak = 0;
      for (let i = start; i + 1 < data.length; i += 2)
        peak = Math.max(peak, Math.abs(data.readInt16LE(i)));
      if (peak < 1000 || Math.abs(info.durationMs - original.preset.durationMs) > 50)
        return original;
      if (!fs.existsSync(original.audioPath)) return null;
      await fsp.rename(temp, target);
    }
    return { ...original, audioPath: target };
  } catch {
    // An unavailable filter must not make an authorized preset unusable.
    return original;
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
  }
}

export async function deleteUserVoicePreset(stateDir: string, voiceId: string): Promise<boolean> {
  if (!USER_VOICE_ID_PATTERN.test(voiceId)) return false;
  const items = await readIndex(stateDir);
  const next = items.filter((item) => item.id !== voiceId);
  const audioPath = wavPathFor(stateDir, voiceId);
  const existed = next.length !== items.length || fs.existsSync(audioPath);
  if (!existed) return false;
  await fsp.rm(audioPath, { force: true }).catch(() => undefined);
  await fsp.rm(promptPath(audioPath), { force: true });
  await writeIndexAtomic(stateDir, next);
  return true;
}

export async function createUserVoicePreset(
  stateDir: string,
  input: {
    readonly label: unknown;
    readonly referenceText: unknown;
    readonly authorized: unknown;
    readonly gender?: unknown;
    readonly style?: unknown;
    readonly pitchRatio?: unknown;
    readonly sourceAudioPath?: string | undefined;
    readonly audioBuffer?: Buffer | undefined;
  },
): Promise<UserVoicePreset> {
  if (input.authorized !== true) {
    throw new UserVoiceError('TTS_REFERENCE_UNAUTHORIZED', 403);
  }
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  const referenceText = typeof input.referenceText === 'string' ? input.referenceText.trim() : '';
  if (!label || label.length > 80 || !referenceText || referenceText.length > 500) {
    throw new UserVoiceError('USER_VOICE_INVALID_INPUT', 400);
  }
  if (!input.sourceAudioPath && !input.audioBuffer) {
    throw new UserVoiceError('USER_VOICE_INVALID_INPUT', 400);
  }
  if (input.audioBuffer && input.audioBuffer.length > MAX_USER_VOICE_BYTES) {
    throw new UserVoiceError('USER_VOICE_TOO_LARGE', 413);
  }

  const gender: UserVoicePreset['gender'] =
    input.gender === 'female' || input.gender === 'male' ? input.gender : 'neutral';
  const style =
    typeof input.style === 'string' && input.style.trim()
      ? input.style.trim().slice(0, 60)
      : 'Custom';
  const pitchRatio =
    typeof input.pitchRatio === 'number' && Number.isFinite(input.pitchRatio)
      ? Math.max(0.7, Math.min(1.3, input.pitchRatio))
      : 1.0;

  const dir = voicesDir(stateDir);
  await fsp.mkdir(dir, { recursive: true });
  const voiceId = `uv-${randomBytes(6).toString('hex')}`;
  const finalWav = wavPathFor(stateDir, voiceId);
  const tmpIn = path.join(dir, `.tmp-in-${voiceId}`);
  const tmpOut = path.join(dir, `.tmp-out-${voiceId}.wav`);

  try {
    let inPath = input.sourceAudioPath;
    if (input.audioBuffer) {
      await fsp.writeFile(tmpIn, input.audioBuffer);
      inPath = tmpIn;
    }
    if (!inPath || !fs.existsSync(inPath)) {
      throw new UserVoiceError('USER_VOICE_INVALID_INPUT', 400);
    }

    await transcodeToReferenceWav(inPath, tmpOut);
    const wavBuf = await fsp.readFile(tmpOut);
    const info = validateWavBuffer(wavBuf);
    if (
      info.durationMs < MIN_USER_VOICE_DURATION_MS ||
      info.durationMs > MAX_USER_VOICE_DURATION_MS
    ) {
      throw new UserVoiceError('USER_VOICE_DURATION_OUT_OF_RANGE', 422);
    }

    await fsp.rename(tmpOut, finalWav);
    const preset: UserVoicePreset = {
      id: voiceId,
      label,
      gender,
      style,
      pitchRatio,
      referenceText,
      durationMs: info.durationMs,
      createdAt: new Date().toISOString(),
      authorized: true,
      provenance: 'user-local-voice',
    };
    const existing = await readIndex(stateDir);
    await writeIndexAtomic(stateDir, [...existing, preset]);
    return preset;
  } catch (err) {
    await fsp.rm(tmpOut, { force: true }).catch(() => undefined);
    await fsp.rm(finalWav, { force: true }).catch(() => undefined);
    if (err instanceof UserVoiceError) throw err;
    throw new UserVoiceError('USER_VOICE_TRANSCODE_FAILED', 422);
  } finally {
    await fsp.rm(tmpIn, { force: true }).catch(() => undefined);
  }
}
