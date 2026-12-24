/**
 * Detects beats in audio files and prints one JSON object keyed by file name, with
 * one result for each --opts given.
 *   node run-detect.ts [--opts '{"tightness":200}']... <audio>...
 */
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import {
  BEAT_SAMPLE_RATE,
  beatsFromOnsets,
  onsetStrength,
  type BeatOptions,
} from '../../../apps/server/src/beat-detect.ts';

const { values, positionals } = parseArgs({
  options: { opts: { type: 'string', multiple: true, default: ['{}'] } },
  allowPositionals: true,
});
const overrides = values.opts.map((text) => JSON.parse(text) as Partial<BeatOptions>);
const results: Record<string, unknown> = {};
for (const file of positionals) {
  const decoded = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-protocol_whitelist',
      'file',
      '-i',
      file,
      '-vn',
      '-ac',
      '1',
    ].concat(['-ar', String(BEAT_SAMPLE_RATE), '-f', 'f32le', 'pipe:1']),
    { maxBuffer: 2 ** 31 - 1 },
  );
  if (decoded.status !== 0) throw new Error(`ffmpeg could not decode ${basename(file)}`);
  const bytes = decoded.stdout;
  const samples = new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~3)),
  );
  const start = performance.now();
  const onsets = onsetStrength(samples);
  const onsetMs = performance.now() - start;
  results[basename(file)] = overrides.map((options) => {
    const from = performance.now();
    const result = beatsFromOnsets(onsets, options);
    return { ...result, ms: Math.round(onsetMs + performance.now() - from) };
  });
}
process.stdout.write(JSON.stringify(results));
