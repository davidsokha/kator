import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BUILTIN_KHMER_VOICE_PRESETS, type KhmerVoicePreset } from '@kator/contracts';
import type { LocalModelManager } from './local-models.js';
import type { LocalTaskSupervisor } from './local-tasks.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { generateKhmerSpeech, validateWavBuffer } from './tts-generation.js';

const execFileAsync = promisify(execFile);

export type BuiltinVoicePresetSource =
  'authorized-local-pack' | 'bundled-curated-v1' | 'voxpocket-bootstrapped-v1';

interface PresetSidecarMetadata {
  readonly schemaVersion: 1;
  readonly presetId: string;
  readonly source: BuiltinVoicePresetSource;
  readonly referenceText: string;
  readonly pitchRatio: number;
  readonly provenance: string;
}

export interface ResolvedBuiltinVoicePreset {
  readonly preset: KhmerVoicePreset;
  readonly audioPath: string;
  readonly referenceText: string;
  readonly authorized: true;
  readonly pitchRatio: number;
  readonly provenance: string;
  readonly source: BuiltinVoicePresetSource;
}

export interface ResolveBuiltinVoicePresetOptions {
  readonly signal?: AbortSignal | undefined;
  readonly models?: LocalModelManager | undefined;
  readonly tasks?: LocalTaskSupervisor | undefined;
  /** Test-only flag to bypass bundled curated anchors and exercise bootstrap/fail-closed paths. */
  readonly disableBundledLookup?: boolean | undefined;
  /** Optional custom anchor synthesizer used by hermetic tests; defaults to unconditional VoxPocket. */
  readonly bootstrapAnchor?:
    | ((input: {
        readonly preset: KhmerVoicePreset;
        readonly outputDir: string;
      }) => Promise<string>)
    | undefined;
}

function resolveBundledAnchorPath(presetId: string): string | null {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env['KATOR_VOICE_PRESETS_DIR'],
    path.resolve(thisDir, '..', 'assets', 'voice-presets'),
    path.resolve(thisDir, '..', '..', 'voice-presets'),
    path.resolve(process.cwd(), 'apps', 'server', 'assets', 'voice-presets'),
    path.resolve(process.cwd(), 'assets', 'voice-presets'),
  ].filter((d): d is string => Boolean(d));

  for (const dir of candidates) {
    const wavPath = path.join(dir, `${presetId}.wav`);
    if (fs.existsSync(wavPath) && fs.statSync(wavPath).isFile()) {
      return wavPath;
    }
  }
  return null;
}

// Local pack references stay outside the repository and use distinct IDs so
// saved sessions continue to resolve the voice originally selected.
const dramaVoices = [
  ['female-lead', 'Female Lead', 'female', 'adult', 'narrator'],
  ['young-maid', 'Young Maid', 'female', 'young', 'female'],
  ['mature-lady', 'Mature Lady', 'female', 'mature', 'female'],
  ['young-male', 'Young Male', 'male', 'young', 'male'],
  ['elder-male', 'Elder Male', 'male', 'mature', 'male'],
] as const;

const dramaPresets: readonly KhmerVoicePreset[] = dramaVoices.map(
  ([key, name, gender, ageGroup, role]) => ({
    id: 'km-drama-' + key,
    label: 'Drama ' + name,
    gender,
    ageGroup,
    role,
    style: 'Drama',
    pitchRatio: 1,
    referenceText: '',
    provenance: 'authorized-local-pack',
    authorized: true,
  }),
);

export async function listBuiltinVoicePresets(
  stateDir: string,
): Promise<readonly KhmerVoicePreset[]> {
  const pack: KhmerVoicePreset[] = [];
  for (const preset of dramaPresets) {
    const resolved = await resolveBuiltinVoicePreset(preset.id, stateDir);
    if (!resolved) return BUILTIN_KHMER_VOICE_PRESETS;
    pack.push({
      ...preset,
      referenceText: resolved.referenceText,
      pitchRatio: resolved.pitchRatio,
    });
  }
  return pack;
}

export function findBuiltinVoicePreset(presetId: string): KhmerVoicePreset | null {
  return (
    dramaPresets.find((p) => p.id === presetId) ??
    BUILTIN_KHMER_VOICE_PRESETS.find((p) => p.id === presetId) ??
    null
  );
}

let cachedHasRubberband: boolean | null = null;

async function ffmpegSupportsRubberband(ffmpegBin: string): Promise<boolean> {
  if (cachedHasRubberband !== null) return cachedHasRubberband;
  try {
    const { stdout } = await execFileAsync(ffmpegBin, ['-hide_banner', '-filters'], {
      timeout: 10_000,
    });
    cachedHasRubberband = stdout.includes('rubberband');
  } catch {
    cachedHasRubberband = false;
  }
  return cachedHasRubberband;
}

async function shapeAnchorPitch(
  inputWavPath: string,
  outputWavPath: string,
  pitchRatio: number,
): Promise<void> {
  if (Math.abs(pitchRatio - 1.0) <= 0.005) {
    await fsp.copyFile(inputWavPath, outputWavPath);
    return;
  }
  const clamped = Math.max(0.75, Math.min(1.2, pitchRatio));
  const ffmpegBin = resolveRuntimeTool('ffmpeg') ?? 'ffmpeg';
  const useRubberband = await ffmpegSupportsRubberband(ffmpegBin);
  const filter = useRubberband
    ? `rubberband=pitch=${clamped.toFixed(4)}:formant=preserved`
    : `aresample=44100,asetrate=${Math.round(44100 * clamped)},aresample=44100,atempo=${(1 / clamped).toFixed(4)}`;
  await execFileAsync(
    ffmpegBin,
    [
      '-y',
      '-v',
      'error',
      '-i',
      inputWavPath,
      '-af',
      filter,
      '-ar',
      '24000',
      '-ac',
      '1',
      '-f',
      'wav',
      outputWavPath,
    ],
    { timeout: 30_000 },
  );
}

async function readValidSidecar(
  sidecarPath: string,
  preset: KhmerVoicePreset,
): Promise<PresetSidecarMetadata | null> {
  if (!fs.existsSync(sidecarPath)) return null;
  try {
    const parsed = JSON.parse(
      await fsp.readFile(sidecarPath, 'utf8'),
    ) as Partial<PresetSidecarMetadata>;
    if (
      parsed.schemaVersion !== 1 ||
      parsed.presetId !== preset.id ||
      (parsed.source !== 'authorized-local-pack' &&
        parsed.source !== 'voxpocket-bootstrapped-v1') ||
      typeof parsed.referenceText !== 'string' ||
      !parsed.referenceText.trim() ||
      typeof parsed.pitchRatio !== 'number' ||
      typeof parsed.provenance !== 'string'
    ) {
      return null;
    }
    return parsed as PresetSidecarMetadata;
  } catch {
    return null;
  }
}

/**
 * Resolves a built-in Kator Khmer voice preset to a real spoken Khmer WAV reference:
 * 1. Reuses a verified authorized local voice pack or previously bootstrapped VoxPocket anchor
 *    (validated by `.kator-preset.json` sidecar + WAV header check; legacy non-speech files are ignored).
 * 2. When not yet cached and VoxPocket (or a test anchor synthesizer) is available, bootstraps a
 *    real spoken Khmer anchor unconditionally from VoxPocket and shapes its pitch cleanly with FFmpeg.
 * 3. Fails closed (`null`) if neither is available — never synthesizes a non-speech sine wave.
 */
export async function resolveBuiltinVoicePreset(
  presetId: string,
  stateDir: string,
  options: ResolveBuiltinVoicePresetOptions = {},
): Promise<ResolvedBuiltinVoicePreset | null> {
  const preset = findBuiltinVoicePreset(presetId);
  if (!preset) return null;

  const presetsDir = path.join(stateDir, 'voice-presets');
  if (preset.provenance !== 'authorized-local-pack')
    await fsp.mkdir(presetsDir, { recursive: true });
  const audioPath = path.join(presetsDir, `${preset.id}.wav`);
  const sidecarPath = path.join(presetsDir, `${preset.id}.kator-preset.json`);

  const existingSidecar = await readValidSidecar(sidecarPath, preset);
  if (
    existingSidecar &&
    existingSidecar.source === 'authorized-local-pack' &&
    fs.existsSync(audioPath)
  ) {
    try {
      validateWavBuffer(await fsp.readFile(audioPath));
      return {
        preset,
        audioPath,
        referenceText: existingSidecar.referenceText,
        authorized: true,
        pitchRatio: existingSidecar.pitchRatio,
        provenance: existingSidecar.provenance,
        source: 'authorized-local-pack',
      };
    } catch {
      // Fall through to bundled curated anchor
    }
  }

  // Never synthesize a substitute for a missing or damaged private recording.
  if (preset.provenance === 'authorized-local-pack') return null;

  if (!options.disableBundledLookup) {
    const bundledPath = resolveBundledAnchorPath(preset.id);
    if (bundledPath) {
      try {
        validateWavBuffer(await fsp.readFile(bundledPath));
        return {
          preset,
          audioPath: bundledPath,
          referenceText: preset.referenceText,
          authorized: true,
          pitchRatio: preset.pitchRatio,
          provenance: preset.provenance,
          source: 'bundled-curated-v1',
        };
      } catch {
        // Fall through to cached bootstrap
      }
    }
  }

  if (existingSidecar && fs.existsSync(audioPath)) {
    try {
      validateWavBuffer(await fsp.readFile(audioPath));
      return {
        preset,
        audioPath,
        referenceText: existingSidecar.referenceText,
        authorized: true,
        pitchRatio: existingSidecar.pitchRatio,
        provenance: existingSidecar.provenance,
        source: existingSidecar.source,
      };
    } catch {
      // Fall through to re-bootstrap corrupted WAV
    }
  }

  let rawAnchorPath: string | null = null;
  const bootstrapDir = path.join(presetsDir, '.bootstrap');
  await fsp.mkdir(bootstrapDir, { recursive: true });

  if (options.bootstrapAnchor) {
    rawAnchorPath = await options.bootstrapAnchor({ preset, outputDir: bootstrapDir });
  } else if (options.models && options.tasks) {
    const { filePath } = await generateKhmerSpeech({
      text: preset.referenceText,
      referenceAudioPath: null,
      referenceText: null,
      referenceAuthorized: true,
      allowUnconditionalBuiltin: true,
      models: options.models,
      tasks: options.tasks,
      signal: options.signal,
      outputDir: bootstrapDir,
    });
    rawAnchorPath = filePath;
  } else {
    return null;
  }

  const tmpWav = `${audioPath}.tmp-${process.pid}`;
  await shapeAnchorPitch(rawAnchorPath, tmpWav, preset.pitchRatio);
  validateWavBuffer(await fsp.readFile(tmpWav));
  await fsp.rename(tmpWav, audioPath);

  const sidecar: PresetSidecarMetadata = {
    schemaVersion: 1,
    presetId: preset.id,
    source: 'voxpocket-bootstrapped-v1',
    referenceText: preset.referenceText,
    pitchRatio: preset.pitchRatio,
    provenance: preset.provenance,
  };
  const tmpSidecar = `${sidecarPath}.tmp-${process.pid}`;
  await fsp.writeFile(tmpSidecar, JSON.stringify(sidecar, null, 2), 'utf8');
  await fsp.rename(tmpSidecar, sidecarPath);

  return {
    preset,
    audioPath,
    referenceText: preset.referenceText,
    authorized: true,
    pitchRatio: preset.pitchRatio,
    provenance: preset.provenance,
    source: 'voxpocket-bootstrapped-v1',
  };
}
