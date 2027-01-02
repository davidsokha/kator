import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { MediaAssetRecord } from '@kator/contracts';
import {
  flattenGroups,
  type FootageOf,
  type ParsedFilmDocument,
  type SampledFootage,
} from '@kator/core';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { generatedClipHash } from './generated-clips.js';

const run = promisify(execFile);
const FPS = 4;
const LONG_SIDE = 96;
const TIMEOUT_MS = 20_000;
/** At `LONG_SIDE` and `FPS`, far more than the longest generated clip gives. */
const MAX_BYTES = 16 * 1024 * 1024;
const REMEMBERED = 60;

const known = new Map<string, SampledFootage>();

async function sample(asset: MediaAssetRecord): Promise<SampledFootage | undefined> {
  const found = known.get(asset.sha256);
  if (found) return found;
  const scale = LONG_SIDE / Math.max(asset.width, asset.height);
  const width = Math.max(1, Math.round(asset.width * scale));
  const height = Math.max(1, Math.round(asset.height * scale));
  const size = `fps=${String(FPS)},scale=${String(width)}:${String(height)}:flags=area`;
  try {
    const { stdout } = await run(
      resolveRuntimeTool('ffmpeg'),
      [
        ...['-v', 'error', '-nostdin', '-protocol_whitelist', 'file'],
        ...(asset.transparent ? ['-c:v', asset.codec === 'vp8' ? 'libvpx' : 'libvpx-vp9'] : []),
        ...[
          '-i',
          asset.locator,
          '-an',
          '-vf',
          `${size},format=${asset.transparent ? 'yuva444p' : 'yuv444p'}`,
        ],
        ...['-f', 'rawvideo', 'pipe:1'],
      ],
      { encoding: 'buffer', timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, windowsHide: true },
    );
    const pixels = width * height;
    const planes = asset.transparent ? 4 : 3;
    const frames = Math.floor(stdout.length / (pixels * planes));
    const plane = (n: number) =>
      Uint8Array.from(
        Buffer.concat(
          Array.from({ length: frames }, (_, frame) => {
            const from = (frame * planes + n) * pixels;
            return stdout.subarray(from, from + pixels);
          }),
        ),
      );
    const made: SampledFootage = {
      ...{ fps: FPS, width, height, planes: [plane(0), plane(1), plane(2)] },
      ...(asset.transparent ? { alpha: plane(3) } : {}),
    };
    if (known.size >= REMEMBERED) known.delete(known.keys().next().value!);
    known.set(asset.sha256, made);
    return made;
  } catch {
    // Only a hint depends on it.
    return undefined;
  }
}

/** Small pictures of the clips that agents made, when `film` has a subject on its own and titles. */
export async function sampleSubjects(
  assets: readonly MediaAssetRecord[],
  film: ParsedFilmDocument,
): Promise<FootageOf> {
  const clips = flattenGroups(film).tracks.flatMap((track) => track.clips);
  if (!clips.some((clip) => clip.attrs['data-kator-template'] === 'free_text')) {
    return () => undefined;
  }
  const used = new Set(clips.map((clip) => clip.sourcePath));
  const made = assets.filter(
    (asset) => used.has(asset.aliasPath) && generatedClipHash(asset.assetId),
  );
  const samples = new Map<string, SampledFootage>();
  if (!made.some((asset) => asset.transparent)) return () => undefined;
  const waiting = [...made];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let asset = waiting.shift(); asset; asset = waiting.shift()) {
        const sampled = await sample(asset);
        if (sampled) samples.set(asset.assetId, sampled);
      }
    }),
  );
  return (assetId) => samples.get(assetId);
}
