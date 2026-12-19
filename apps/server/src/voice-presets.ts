import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_KHMER_VOICE_PRESETS, type KhmerVoicePreset } from '@kator/contracts';
import { validateWavBuffer } from './tts-generation.js';

const PRESET_SAMPLE_RATE = 24_000;
const PRESET_DURATION_MS = 2_400;

export interface ResolvedBuiltinVoicePreset {
  readonly preset: KhmerVoicePreset;
  readonly audioPath: string;
  readonly referenceText: string;
  readonly authorized: true;
  readonly pitchRatio: number;
  readonly provenance: string;
}

export function findBuiltinVoicePreset(presetId: string): KhmerVoicePreset | null {
  return BUILTIN_KHMER_VOICE_PRESETS.find((p) => p.id === presetId) ?? null;
}

/**
 * Synthesizes a deterministic, MIT-clean 16-bit PCM WAV reference clip whose fundamental
 * frequency and gentle formant envelope reflect the preset's gender and pitchRatio.
 * Contains zero third-party or unlicensed audio recordings.
 */
function synthesizePresetWav(preset: KhmerVoicePreset): Buffer {
  const numSamples = Math.round((PRESET_DURATION_MS / 1000) * PRESET_SAMPLE_RATE);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(PRESET_SAMPLE_RATE, 24);
  buf.writeUInt32LE(PRESET_SAMPLE_RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  const baseF0 = (preset.gender === 'female' ? 210 : 125) * preset.pitchRatio;
  for (let i = 0; i < numSamples; i++) {
    const t = i / PRESET_SAMPLE_RATE;
    const fadeIn = Math.min(1, t / 0.04);
    const fadeOut = Math.min(1, (PRESET_DURATION_MS / 1000 - t) / 0.04);
    const prosody = 0.65 + 0.35 * Math.sin(2 * Math.PI * 2.5 * t);
    const f0 = baseF0 * (1 + 0.03 * Math.sin(2 * Math.PI * 1.8 * t));
    const sample =
      (0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.28 * Math.sin(2 * Math.PI * 2 * f0 * t) +
        0.12 * Math.sin(2 * Math.PI * 3 * f0 * t)) *
      0.28 *
      fadeIn *
      fadeOut *
      prosody;
    const clamped = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(clamped, 44 + i * 2);
  }
  return buf;
}

/**
 * Materializes (or reuses) a deterministic, validated MIT-clean PCM WAV reference for a built-in
 * Kator Khmer voice preset under `<stateDir>/voice-presets/<presetId>.wav`.
 * Returns `null` for any non-preset ID (so custom project assets still require explicit grants).
 */
export async function resolveBuiltinVoicePreset(
  presetId: string,
  stateDir: string,
): Promise<ResolvedBuiltinVoicePreset | null> {
  const preset = findBuiltinVoicePreset(presetId);
  if (!preset) return null;

  const presetsDir = path.join(stateDir, 'voice-presets');
  await fsp.mkdir(presetsDir, { recursive: true });
  const audioPath = path.join(presetsDir, `${preset.id}.wav`);

  let needsWrite = true;
  if (fs.existsSync(audioPath)) {
    try {
      validateWavBuffer(await fsp.readFile(audioPath));
      needsWrite = false;
    } catch {
      needsWrite = true;
    }
  }

  if (needsWrite) {
    const wav = synthesizePresetWav(preset);
    validateWavBuffer(wav);
    const tmpPath = `${audioPath}.tmp-${process.pid}`;
    await fsp.writeFile(tmpPath, wav);
    await fsp.rename(tmpPath, audioPath);
  }

  return {
    preset,
    audioPath,
    referenceText: preset.referenceText,
    authorized: true,
    pitchRatio: preset.pitchRatio,
    provenance: preset.provenance,
  };
}
