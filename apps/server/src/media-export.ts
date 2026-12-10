import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { parseFilmComposition, rationalTimeToSeconds, type ParsedClip } from '@kator/core';
import { verifyFileSha256 } from './media-proxy.js';

/**
 * Gate 6 — Integrated authoritative MP4 export pipeline.
 *
 * Exports directly from an immutable project revision (`film.html` + registered originals,
 * never editing proxies), honoring stage dimensions, trims, source offsets, rational timebase,
 * track mute/hide semantics, pre/post original SHA-256 verification, real FFmpeg progress,
 * cancellation, and atomic `.tmp` publication.
 */

export type ExportJobStatus = 'running' | 'completed' | 'cancelled' | 'failed';

export interface ExportJobState {
  readonly jobId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly status: ExportJobStatus;
  readonly progress: number;
  readonly outputPath?: string | undefined;
  readonly error?: string | undefined;
  readonly startedAt: string;
  readonly finishedAt?: string | undefined;
}

interface ExportSegment {
  readonly clip: ParsedClip;
  readonly sourcePath: string;
  readonly sha256: string;
  readonly sourceInSec: number;
  readonly sourceOutSec: number;
  readonly durationSec: number;
  readonly muted: boolean;
  readonly hidden: boolean;
}

interface ActiveJobRecord {
  state: ExportJobState;
  readonly controller: AbortController;
  promise: Promise<ExportJobState>;
}

/** Resolves ordered active video segments from `film.html` against registered originals. */
export function buildExportPlan(
  filmHtml: string,
  metadata: ProjectMetadata,
): {
  readonly width: number;
  readonly height: number;
  readonly fpsNumerator: number;
  readonly fpsDenominator: number;
  readonly totalDurationSec: number;
  readonly segments: readonly ExportSegment[];
} {
  const doc = parseFilmComposition(filmHtml, {
    rateNumerator: metadata.defaultTimebase.rateNumerator,
    rateDenominator: metadata.defaultTimebase.rateDenominator,
  });

  const assetByAlias = new Map(metadata.assets.map((a) => [a.aliasPath, a]));
  const assetByLocator = new Map(metadata.assets.map((a) => [a.locator, a]));

  const segments: ExportSegment[] = [];
  for (const track of doc.tracks) {
    const muted = track.attrs['muted'] === true || track.attrs['muted'] === 'true';
    const hidden = track.attrs['hidden'] === true || track.attrs['hidden'] === 'true';
    for (const clip of track.clips) {
      if (clip.disabled || clip.tag !== 'video') continue;
      const asset = assetByAlias.get(clip.sourcePath) ?? assetByLocator.get(clip.sourcePath);
      if (!asset) {
        throw new Error(`MISSING_ORIGINAL_ASSET:${clip.sourcePath}`);
      }
      const sourceInSec = Math.max(0, rationalTimeToSeconds(clip.sourceIn));
      const sourceOutSec = Math.max(sourceInSec, rationalTimeToSeconds(clip.sourceOut));
      const durationSec = sourceOutSec - sourceInSec;
      if (durationSec <= 0) continue;
      segments.push({
        clip,
        sourcePath: asset.locator,
        sha256: asset.sha256,
        sourceInSec,
        sourceOutSec,
        durationSec,
        muted,
        hidden,
      });
    }
  }

  segments.sort((a, b) => rationalTimeToSeconds(a.clip.at) - rationalTimeToSeconds(b.clip.at));
  if (segments.length === 0) {
    throw new Error('NO_EXPORTABLE_VIDEO_CLIPS');
  }

  const totalDurationSec = segments.reduce((sum, s) => sum + s.durationSec, 0);
  return {
    width: doc.width,
    height: doc.height,
    fpsNumerator: doc.timebase.rateNumerator,
    fpsDenominator: doc.timebase.rateDenominator,
    totalDurationSec,
    segments,
  };
}

/** Builds deterministic FFmpeg filter_complex arguments for the export plan. */
export function buildExportFfmpegArgs(
  plan: ReturnType<typeof buildExportPlan>,
  outputPath: string,
): string[] {
  const args: string[] = ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1'];
  const fpsExpr = `${String(plan.fpsNumerator)}/${String(plan.fpsDenominator)}`;
  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i]!;
    args.push('-i', seg.sourcePath);

    const vLabel = `v${String(i)}`;
    const aLabel = `a${String(i)}`;
    const startStr = seg.sourceInSec.toFixed(6);
    const endStr = seg.sourceOutSec.toFixed(6);
    const durStr = seg.durationSec.toFixed(6);

    if (seg.hidden) {
      filterParts.push(
        `color=c=black:s=${String(plan.width)}x${String(plan.height)}:r=${fpsExpr}:d=${durStr},format=yuv420p,setsar=1[${vLabel}]`,
      );
    } else {
      filterParts.push(
        `[${String(i)}:v]trim=start=${startStr}:end=${endStr},setpts=PTS-STARTPTS,fps=${fpsExpr},scale=${String(plan.width)}:${String(plan.height)}:force_original_aspect_ratio=decrease,pad=${String(plan.width)}:${String(plan.height)}:(ow-iw)/2:(oh-ih)/2,format=yuv420p,setsar=1[${vLabel}]`,
      );
    }

    if (seg.muted) {
      filterParts.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${durStr},asetpts=PTS-STARTPTS[${aLabel}]`,
      );
    } else {
      filterParts.push(
        `[${String(i)}:a]atrim=start=${startStr}:end=${endStr},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[${aLabel}]`,
      );
    }

    concatInputs.push(`[${vLabel}][${aLabel}]`);
  }

  filterParts.push(
    `${concatInputs.join('')}concat=n=${String(plan.segments.length)}:v=1:a=1[vout][aout]`,
  );

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    outputPath,
  );
  return args;
}

function runExportFfmpeg(
  args: readonly string[],
  totalDurationSec: number,
  options: {
    readonly ffmpegBin?: string;
    readonly signal: AbortSignal;
    readonly onProgress: (progress: number) => void;
  },
): Promise<void> {
  const bin = options.ffmpegBin ?? 'ffmpeg';
  return new Promise<void>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(bin, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    let stdoutBuf = '';
    let settled = false;
    let pendingError: Error | null = null;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      if (pendingError) return;
      pendingError = new Error('EXPORT_CANCELLED');
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited.
      }
      setTimeout(() => finish(pendingError!), 2000).unref();
    };
    options.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice('out_time_us='.length));
          if (Number.isFinite(us) && totalDurationSec > 0) {
            const ratio = Math.min(0.99, Math.max(0, us / 1_000_000 / totalDurationSec));
            options.onProgress(Number(ratio.toFixed(3)));
          }
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });
    child.on('error', (err) => finish(pendingError ?? err));
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
      } else if (code === 0) {
        options.onProgress(1);
        finish();
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish(new Error(`EXPORT_FFMPEG_FAILED (${String(code)})${msg ? `: ${msg}` : ''}`));
      }
    });
  });
}

export class MediaExportManager {
  readonly #exportDir: string;
  readonly #ffmpegBin: string;
  readonly #jobs = new Map<string, ActiveJobRecord>();

  constructor(options: { readonly exportDir: string; readonly ffmpegBin?: string }) {
    this.#exportDir = options.exportDir;
    this.#ffmpegBin = options.ffmpegBin ?? 'ffmpeg';
    fs.mkdirSync(this.#exportDir, { recursive: true });
  }

  getJob(jobId: string): ExportJobState | undefined {
    return this.#jobs.get(jobId)?.state;
  }

  startExport(input: {
    readonly filmHtml: string;
    readonly metadata: ProjectMetadata;
    readonly expectedRevision?: string | undefined;
    readonly outputFilename?: string | undefined;
  }): ExportJobState {
    if (input.expectedRevision && input.expectedRevision !== input.metadata.activeRevision) {
      throw new Error('STALE_REVISION');
    }

    const plan = buildExportPlan(input.filmHtml, input.metadata);
    const jobId = `exp-${randomUUID().slice(0, 8)}`;
    const safeName = (
      input.outputFilename ?? `kator-export-${input.metadata.activeRevision}-${jobId}.mp4`
    ).replace(/[^A-Za-z0-9._-]/g, '_');
    const finalPath = path.join(this.#exportDir, safeName);
    const tmpPath = path.join(
      this.#exportDir,
      `${safeName}.tmp.${String(process.pid)}.${randomBytes(4).toString('hex')}.mp4`,
    );

    const controller = new AbortController();
    const initialState: ExportJobState = {
      jobId,
      projectId: input.metadata.projectId,
      revision: input.metadata.activeRevision,
      status: 'running',
      progress: 0,
      startedAt: new Date().toISOString(),
    };

    const record: ActiveJobRecord = {
      state: initialState,
      controller,
      promise: Promise.resolve(initialState),
    };

    const run = (async (): Promise<ExportJobState> => {
      try {
        // Pre-export original integrity verification (never use proxies).
        const uniqueOriginals = new Map<string, string>();
        for (const seg of plan.segments) {
          uniqueOriginals.set(seg.sourcePath, seg.sha256);
        }
        for (const [srcPath, expectedSha] of uniqueOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (controller.signal.aborted) throw new Error('EXPORT_CANCELLED');
          if (!ok) throw new Error(`ORIGINAL_MEDIA_CHANGED:${path.basename(srcPath)}`);
        }

        const args = buildExportFfmpegArgs(plan, tmpPath);
        await runExportFfmpeg(args, plan.totalDurationSec, {
          ffmpegBin: this.#ffmpegBin,
          signal: controller.signal,
          onProgress: (progress) => {
            if (record.state.status === 'running') {
              record.state = { ...record.state, progress };
            }
          },
        });

        // Post-export original integrity verification.
        for (const [srcPath, expectedSha] of uniqueOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (!ok)
            throw new Error(`ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT:${path.basename(srcPath)}`);
        }

        fs.renameSync(tmpPath, finalPath);
        record.state = {
          ...record.state,
          status: 'completed',
          progress: 1,
          outputPath: finalPath,
          finishedAt: new Date().toISOString(),
        };
        return record.state;
      } catch (err) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors.
        }
        const message = err instanceof Error ? err.message : String(err);
        const cancelled = controller.signal.aborted || message === 'EXPORT_CANCELLED';
        record.state = {
          ...record.state,
          status: cancelled ? 'cancelled' : 'failed',
          error: cancelled ? undefined : message,
          finishedAt: new Date().toISOString(),
        };
        return record.state;
      }
    })();

    record.promise = run;
    this.#jobs.set(jobId, record);
    return initialState;
  }

  async waitForJob(jobId: string): Promise<ExportJobState | undefined> {
    const record = this.#jobs.get(jobId);
    if (!record) return undefined;
    return record.promise;
  }

  cancel(jobId: string): boolean {
    const record = this.#jobs.get(jobId);
    if (!record || record.state.status !== 'running') return false;
    record.controller.abort();
    return true;
  }

  cancelAll(): void {
    for (const record of this.#jobs.values()) {
      if (record.state.status === 'running') {
        record.controller.abort();
      }
    }
  }
}
