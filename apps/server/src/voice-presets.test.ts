import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_KHMER_VOICE_PRESETS } from '@kator/contracts';
import { validateWavBuffer } from './tts-generation.js';
import { createDubbingSession } from './dubbing-session.js';
import {
  listBuiltinVoicePresets,
  findBuiltinVoicePreset,
  resolveBuiltinVoicePreset,
} from './voice-presets.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

function makeValidPcmWav(durationMs = 800, sampleRate = 24000): Buffer {
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 4000), 44 + i * 2);
  }
  return buf;
}

describe('voice-presets', () => {
  it('resolves all 6 bundled listening-verified Khmer voice preset anchors immediately', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-voice-presets-bundled-'));
    tempDirs.push(stateDir);

    expect(BUILTIN_KHMER_VOICE_PRESETS).toHaveLength(6);
    for (const preset of BUILTIN_KHMER_VOICE_PRESETS) {
      const resolved = await resolveBuiltinVoicePreset(preset.id, stateDir);
      expect(resolved, preset.id).not.toBeNull();
      expect(resolved!.authorized).toBe(true);
      expect(resolved!.source).toBe('bundled-curated-v1');
      const info = validateWavBuffer(fs.readFileSync(resolved!.audioPath));
      expect(info.sampleRate).toBe(24_000);
      expect(info.channels).toBe(1);
      expect(info.durationMs).toBeGreaterThan(1500);
    }
  });

  it('bootstraps, shapes, caches, and reuses real Khmer speech anchors with sidecar verification', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-voice-presets-'));
    tempDirs.push(stateDir);

    expect(BUILTIN_KHMER_VOICE_PRESETS.length).toBeGreaterThanOrEqual(6);
    const bootstrapAnchor = vi.fn(
      async ({ preset, outputDir }: { preset: { id: string }; outputDir: string }) => {
        const p = path.join(outputDir, `${preset.id}-raw.wav`);
        fs.writeFileSync(p, makeValidPcmWav(900));
        return p;
      },
    );

    const first = await resolveBuiltinVoicePreset('km-male-deep', stateDir, {
      disableBundledLookup: true,
      bootstrapAnchor,
    });
    expect(first).not.toBeNull();
    expect(first!.authorized).toBe(true);
    expect(first!.source).toBe('voxpocket-bootstrapped-v1');
    expect(fs.existsSync(first!.audioPath)).toBe(true);
    expect(validateWavBuffer(fs.readFileSync(first!.audioPath)).durationMs).toBeGreaterThan(500);
    expect(bootstrapAnchor).toHaveBeenCalledTimes(1);

    // Second call reuses verified cache without re-bootstrapping
    const second = await resolveBuiltinVoicePreset('km-male-deep', stateDir, {
      disableBundledLookup: true,
      bootstrapAnchor,
    });
    expect(second?.audioPath).toBe(first!.audioPath);
    expect(bootstrapAnchor).toHaveBeenCalledTimes(1);
  });

  it('fails closed when no verified pack or VoxPocket bootstrap is available and ignores legacy unverified WAVs', async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-voice-presets-empty-'));
    tempDirs.push(stateDir);

    // Plant a legacy WAV without a valid .kator-preset.json sidecar
    const presetsDir = path.join(stateDir, 'voice-presets');
    fs.mkdirSync(presetsDir, { recursive: true });
    fs.writeFileSync(path.join(presetsDir, 'km-narrator-warm.wav'), makeValidPcmWav(500));

    // Without bootstrap or sidecar (and bundled lookup bypassed), fails closed instead of using unverified legacy WAV
    expect(
      await resolveBuiltinVoicePreset('km-narrator-warm', stateDir, { disableBundledLookup: true }),
    ).toBeNull();
    expect(findBuiltinVoicePreset('custom-asset-99')).toBeNull();
    expect(await resolveBuiltinVoicePreset('custom-asset-99', stateDir)).toBeNull();
  });
});

it('uses a complete Drama pack for new sessions and never substitutes broken references', async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-drama-'));
  tempDirs.push(stateDir);
  const dir = path.join(stateDir, 'voice-presets');
  fs.mkdirSync(dir);
  const ids = ['female-lead', 'young-maid', 'mature-lady', 'young-male', 'elder-male'].map(
    (key) => 'km-drama-' + key,
  );
  for (const id of ids) {
    fs.writeFileSync(path.join(dir, id + '.wav'), makeValidPcmWav(3000));
    fs.writeFileSync(
      path.join(dir, id + '.kator-preset.json'),
      JSON.stringify({
        schemaVersion: 1,
        presetId: id,
        source: 'authorized-local-pack',
        referenceText: 'sample',
        pitchRatio: 1,
        provenance: 'user-local-voice',
      }),
    );
  }
  const presets = await listBuiltinVoicePresets(stateDir);
  expect(presets.map((p) => p.id)).toEqual(ids);
  expect(createDubbingSession({ assetId: 'test', presets }).voices[0]?.referenceId).toBe(ids[0]);
  expect(
    createDubbingSession({ assetId: 'test', mode: 'dialogue', presets }).voices.map(
      (v) => v.referenceId,
    ),
  ).toEqual([ids[0], ids[3], ids[2]]);
  fs.writeFileSync(path.join(dir, ids[0] + '.wav'), 'invalid');
  expect(await listBuiltinVoicePresets(stateDir)).toEqual(BUILTIN_KHMER_VOICE_PRESETS);
  expect(await resolveBuiltinVoicePreset(ids[0]!, stateDir)).toBeNull();
  expect((await resolveBuiltinVoicePreset('km-narrator-warm', stateDir))?.source).toBe(
    'bundled-curated-v1',
  );
});
