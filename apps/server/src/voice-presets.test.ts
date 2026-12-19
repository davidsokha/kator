import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_KHMER_VOICE_PRESETS } from '@kator/contracts';
import { validateWavBuffer } from './tts-generation.js';
import { resolveBuiltinVoicePreset } from './voice-presets.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('voice-presets', () => {
  it('materializes valid, MIT-clean WAV files for all 6+ built-in Khmer voice presets', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-presets-'));
    tempDirs.push(dir);
    expect(BUILTIN_KHMER_VOICE_PRESETS.length).toBeGreaterThanOrEqual(6);

    for (const preset of BUILTIN_KHMER_VOICE_PRESETS) {
      const resolved = await resolveBuiltinVoicePreset(preset.id, dir);
      expect(resolved).not.toBeNull();
      expect(resolved!.authorized).toBe(true);
      expect(resolved!.provenance).toBe('kator-builtin-synthetic-mit');
      expect(fs.existsSync(resolved!.audioPath)).toBe(true);
      const info = validateWavBuffer(await fsp.readFile(resolved!.audioPath));
      expect(info.sampleRate).toBe(24_000);
      expect(info.channels).toBe(1);
      expect(info.durationMs).toBeGreaterThanOrEqual(2000);
    }
  });

  it('returns null for arbitrary non-preset asset IDs so custom assets still require explicit grants', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-presets-'));
    tempDirs.push(dir);
    expect(await resolveBuiltinVoicePreset('custom-asset-123', dir)).toBeNull();
  });
});
