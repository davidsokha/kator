import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_MEDIA } from '@kator/core';
import { probeFileForImport, probeMedia, scanMediaFolder } from './media-import.js';
import { resolveRuntimeTool, SELF_CONTAINED_FORMATS } from './runtime-tools.js';

const ENCODERS: Record<Exclude<keyof typeof SUPPORTED_MEDIA, '.svg'>, readonly string[]> = {
  '.mp4': ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  '.mov': ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  '.mkv': ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
  '.webm': ['-c:v', 'libvpx'],
  '.mp3': ['-c:a', 'libmp3lame'],
  '.wav': ['-c:a', 'pcm_s16le'],
  '.m4a': ['-c:a', 'aac'],
  '.jpg': ['-frames:v', '1'],
  '.jpeg': ['-frames:v', '1'],
  '.png': ['-frames:v', '1'],
  '.webp': ['-frames:v', '1', '-c:v', 'libwebp'],
};

let dir: string;

function generate(name: string, kind: string, args: readonly string[]): string {
  const target = path.join(dir, name);
  const source = kind === 'audio' ? 'sine=duration=1' : 'testsrc=duration=1:size=64x64:rate=25';
  execFileSync(
    resolveRuntimeTool('ffmpeg'),
    ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', source, ...args, target],
    { stdio: 'ignore' },
  );
  return target;
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-media-import-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('media import formats', () => {
  it('accepts every supported file type', async () => {
    for (const [extension, { kind }] of Object.entries(SUPPORTED_MEDIA)) {
      // Drawn first: svg-picture.test.ts.
      if (extension === '.svg') continue;
      const args = ENCODERS[extension as keyof typeof ENCODERS];
      const file = generate(`real${extension}`, kind, args);
      expect(await probeFileForImport(file), extension).toMatchObject({ kind });
    }
  }, 60_000);

  it('counts every frame of a clip whose length is not a round decimal', () => {
    for (const frames of [103, 123]) {
      const file = path.join(dir, `frames-${frames}.mp4`);
      execFileSync(resolveRuntimeTool('ffmpeg'), [
        ...['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=s=64x64:r=30'],
        ...['-frames:v', String(frames), '-pix_fmt', 'yuv420p', file],
      ]);
      expect(probeMedia(file, 'video')?.duration.ticks).toBe(String(frames));
    }
  });

  it('refuses playlists that are named like media', async () => {
    const folder = path.join(dir, 'playlists');
    fs.mkdirSync(folder);
    fs.copyFileSync(
      generate('other.mp4', 'video', ENCODERS['.mp4']),
      path.join(folder, 'other.ts'),
    );
    const concat = path.join(folder, 'concat.mp4');
    fs.writeFileSync(concat, 'ffconcat version 1.0\nfile other.ts\n');
    const hls = path.join(folder, 'hls.mp4');
    fs.writeFileSync(
      hls,
      '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nother.ts\n#EXT-X-ENDLIST\n',
    );

    // Without the format list FFmpeg follows this playlist, so the refusal below is not accidental.
    const unrestricted = execFileSync(
      resolveRuntimeTool('ffprobe'),
      ['-v', 'error', '-show_entries', 'format=format_name', '-of', 'csv=p=0', concat],
      { encoding: 'utf8' },
    );
    expect(unrestricted.trim()).toBe('concat');

    expect(await probeFileForImport(concat)).toBeNull();
    expect(await probeFileForImport(hls)).toBeNull();
    expect(scanMediaFolder(folder)).toMatchObject({ assets: [], skipped: 2 });
  }, 30_000);

  it('lists no format that opens other files', () => {
    const formats = SELF_CONTAINED_FORMATS.split(',');
    for (const format of ['concat', 'hls', 'dash', 'webm_dash_manifest', 'avisynth', 'lavfi']) {
      expect(formats).not.toContain(format);
    }
  });
});
