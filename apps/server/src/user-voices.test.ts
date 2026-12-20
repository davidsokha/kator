import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateWavBuffer } from './tts-generation.js';
import {
  UserVoiceError,
  createUserVoicePreset,
  deleteUserVoicePreset,
  listUserVoicePresets,
  resolveUserVoicePreset,
  resolveUserVoiceForSynthesis,
} from './user-voices.js';

function makePcmToneWav(durationMs = 2_000, sampleRate = 44_100): Buffer {
  const numSamples = Math.round((durationMs / 1000) * sampleRate);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.25 * 32767);
    buf.writeInt16LE(val, 44 + i * 2);
  }
  return buf;
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await fsp.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('user-voices', () => {
  it('creates, normalizes to 24kHz mono WAV, lists, resolves, and deletes a user voice preset', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-my-voices-'));
    tempDirs.push(dir);

    const created = await createUserVoicePreset(dir, {
      label: 'My Narrator',
      referenceText: 'សួស្ដីអ្នកទាំងអស់គ្នា',
      authorized: true,
      gender: 'female',
      audioBuffer: makePcmToneWav(2_000, 44_100),
    });

    expect(created.id).toMatch(/^uv-[a-f0-9]{12}$/);
    expect(created.authorized).toBe(true);
    expect(created.provenance).toBe('user-local-voice');
    expect(created.durationMs).toBeGreaterThanOrEqual(1_000);

    const listed = await listUserVoicePresets(dir);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe(created.id);

    const resolved = await resolveUserVoicePreset(created.id, dir);
    expect(resolved).not.toBeNull();
    expect(fs.existsSync(resolved!.audioPath)).toBe(true);
    const wavInfo = validateWavBuffer(await fsp.readFile(resolved!.audioPath));
    expect(wavInfo.sampleRate).toBe(24_000);
    expect(wavInfo.channels).toBe(1);

    const before = await fsp.readFile(resolved!.audioPath);
    const prompt = await resolveUserVoiceForSynthesis(created.id, dir);
    expect(prompt!.audioPath).not.toBe(resolved!.audioPath);
    const stamp = fs.statSync(prompt!.audioPath).mtimeMs;
    expect((await resolveUserVoiceForSynthesis(created.id, dir))!.audioPath).toBe(
      prompt!.audioPath,
    );
    expect(fs.statSync(prompt!.audioPath).mtimeMs).toBe(stamp);
    expect(before.equals(await fsp.readFile(resolved!.audioPath))).toBe(true);
    expect(await deleteUserVoicePreset(dir, created.id)).toBe(true);
    expect(await listUserVoicePresets(dir)).toHaveLength(0);
    expect(fs.existsSync(resolved!.audioPath)).toBe(false);
    expect(fs.existsSync(prompt!.audioPath)).toBe(false);
  });

  it('refuses unauthorized creation and path traversal IDs', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kator-my-voices-neg-'));
    tempDirs.push(dir);

    await expect(
      createUserVoicePreset(dir, {
        label: 'Unauthorized',
        referenceText: 'សួស្ដី',
        authorized: false,
        audioBuffer: makePcmToneWav(2_000),
      }),
    ).rejects.toThrowError(new UserVoiceError('TTS_REFERENCE_UNAUTHORIZED', 403));

    expect(await resolveUserVoicePreset('../outside', dir)).toBeNull();
    expect(await deleteUserVoicePreset(dir, '../outside')).toBe(false);
  });
});
