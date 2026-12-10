import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { parseFilmComposition } from '@kator/core';
import { verifyFileSha256 } from './media-proxy.js';

/**
 * Gate 6 — Integrated authoritative MP4 export pipeline via OpenFilm (`openfilm film render`).
 *
 * Per D05 and ADR-G4-01, OpenFilm is the sole authoritative composition renderer so timeline
 * gaps, overlapping tracks, independent audio, images, and Gate 5 procedural templates are
 * rendered faithfully from the immutable `film.html` revision using registered original media
 * (never editing proxies).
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

export interface OpenFilmRenderInvocation {
  readonly projectDir: string;
  readonly filmHtmlPath: string;
  readonly outputPath: string;
  readonly fps: string;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: number) => void;
}

export type OpenFilmRendererFn = (invocation: OpenFilmRenderInvocation) => Promise<void>;

interface ActiveJobRecord {
  state: ExportJobState;
  readonly controller: AbortController;
  promise: Promise<ExportJobState>;
}

const MAX_RETAINED_JOBS = 32;

/** Builds a scrubbed environment for OpenFilm, stripping provider credentials and tokens. */
export function buildScrubbedRendererEnv(): NodeJS.ProcessEnv {
  const allowlist = [
    'PATH',
    'Path',
    'PATHEXT',
    'SYSTEMROOT',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'LANG',
    'LC_ALL',
    'NODE_ENV',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowlist) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

/** Validates that `filePath` is a readable MP4 with at least one video stream via ffprobe. */
export function validateExportedMp4(
  filePath: string,
  options: { readonly ffprobeBin?: string; readonly signal?: AbortSignal } = {},
): Promise<{ readonly width: number; readonly height: number; readonly durationSeconds: number }> {
  const bin = options.ffprobeBin ?? 'ffprobe';
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(
      bin,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,width,height,duration',
        '-of',
        'json',
        filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const out: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => reject(new Error('EXPORT_OUTPUT_VALIDATION_FAILED')));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error('EXPORT_OUTPUT_VALIDATION_FAILED'));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(out).toString('utf8')) as {
          streams?: { codec_type?: string; width?: number; height?: number; duration?: string }[];
        };
        const video = parsed.streams?.find((s) => s.codec_type === 'video');
        const duration = Number(video?.duration ?? 0);
        if (!video?.width || !video?.height || !Number.isFinite(duration) || duration <= 0) {
          reject(new Error('EXPORT_OUTPUT_INVALID_MP4'));
          return;
        }
        resolve({ width: video.width, height: video.height, durationSeconds: duration });
      } catch {
        reject(new Error('EXPORT_OUTPUT_VALIDATION_FAILED'));
      }
    });
  });
}

/**
 * Runs the verified Gate 2 OpenFilm CLI render path:
 * `openfilm film render --out <outputPath> --fps <fps>`
 * inside an immutable revision-bound stage directory with a scrubbed environment.
 */
export function runOpenFilmCliRender(
  invocation: OpenFilmRenderInvocation,
  openfilmBin = process.env.KATOR_OPENFILM_BIN ?? 'openfilm',
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (invocation.signal.aborted) {
      reject(new Error('EXPORT_CANCELLED'));
      return;
    }
    const child = spawn(
      openfilmBin,
      ['film', 'render', '--out', invocation.outputPath, '--fps', invocation.fps],
      {
        cwd: invocation.projectDir,
        env: buildScrubbedRendererEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const stderrChunks: Buffer[] = [];
    let stdoutBuf = '';
    let settled = false;
    let pendingError: Error | null = null;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      invocation.signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      if (pendingError) return;
      pendingError = new Error('EXPORT_CANCELLED');
      try {
        child.kill('SIGTERM');
      } catch {
        // Already exited.
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already exited.
        }
        finish(pendingError!);
      }, 2000).unref();
    };
    invocation.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const pctMatch = /(\d{1,3}(?:\.\d+)?)%/.exec(line);
        if (pctMatch?.[1]) {
          const ratio = Math.min(0.99, Math.max(0, Number(pctMatch[1]) / 100));
          invocation.onProgress(Number(ratio.toFixed(3)));
        }
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') {
        finish(new Error('OPENFILM_UNAVAILABLE'));
      } else {
        finish(pendingError ?? err);
      }
    });
    child.on('close', (code) => {
      if (pendingError) {
        finish(pendingError);
      } else if (code === 0) {
        invocation.onProgress(1);
        finish();
      } else {
        const msg = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish(new Error(`OPENFILM_RENDER_FAILED (${String(code)})${msg ? `: ${msg}` : ''}`));
      }
    });
  });
}

/** Collects all registered original assets referenced by `film.html` for integrity verification. */
export function collectReferencedOriginals(
  filmHtml: string,
  metadata: ProjectMetadata,
): Map<string, string> {
  const doc = parseFilmComposition(filmHtml, {
    rateNumerator: metadata.defaultTimebase.rateNumerator,
    rateDenominator: metadata.defaultTimebase.rateDenominator,
  });
  const assetByAlias = new Map(metadata.assets.map((a) => [a.aliasPath, a]));
  const assetByLocator = new Map(metadata.assets.map((a) => [a.locator, a]));
  const originals = new Map<string, string>();

  for (const track of doc.tracks) {
    for (const clip of track.clips) {
      if (clip.disabled || clip.tag === 'iframe') continue;
      const asset = assetByAlias.get(clip.sourcePath) ?? assetByLocator.get(clip.sourcePath);
      if (!asset) {
        throw new Error(`MISSING_ORIGINAL_ASSET:${clip.sourcePath}`);
      }
      originals.set(asset.locator, asset.sha256);
    }
  }
  return originals;
}

export class MediaExportManager {
  readonly #exportDir: string;
  readonly #renderer: OpenFilmRendererFn;
  readonly #validateOutput: boolean;
  readonly #jobs = new Map<string, ActiveJobRecord>();
  #activeJobId: string | null = null;

  constructor(options: {
    readonly projectDir: string;
    readonly exportDir: string;
    readonly openfilmBin?: string;
    readonly renderer?: OpenFilmRendererFn;
    readonly validateOutput?: boolean;
  }) {
    void options.projectDir;
    this.#exportDir = options.exportDir;
    this.#renderer = options.renderer ?? ((inv) => runOpenFilmCliRender(inv, options.openfilmBin));
    this.#validateOutput = options.validateOutput ?? !options.renderer;
    fs.mkdirSync(this.#exportDir, { recursive: true });
  }

  getJob(jobId: string): ExportJobState | undefined {
    return this.#jobs.get(jobId)?.state;
  }

  #pruneCompletedJobs(): void {
    if (this.#jobs.size <= MAX_RETAINED_JOBS) return;
    for (const [id, rec] of this.#jobs) {
      if (this.#jobs.size <= MAX_RETAINED_JOBS) break;
      if (rec.state.status !== 'running') {
        this.#jobs.delete(id);
      }
    }
  }

  startExport(input: {
    readonly filmHtml: string;
    readonly metadata: ProjectMetadata;
    readonly baseRevision: string;
    readonly outputFilename?: string | undefined;
  }): ExportJobState {
    if (!input.baseRevision || !input.baseRevision.trim()) {
      throw new Error('BASE_REVISION_REQUIRED');
    }
    if (input.baseRevision !== input.metadata.activeRevision) {
      throw new Error('STALE_REVISION');
    }
    if (this.#activeJobId !== null) {
      throw new Error('EXPORT_ALREADY_RUNNING');
    }

    const referencedOriginals = collectReferencedOriginals(input.filmHtml, input.metadata);
    const jobId = `exp-${randomUUID().slice(0, 8)}`;
    const safeName = (
      input.outputFilename ?? `kator-export-${input.metadata.activeRevision}-${jobId}.mp4`
    ).replace(/[^A-Za-z0-9._-]/g, '_');
    const finalPath = path.join(this.#exportDir, safeName);
    if (fs.existsSync(finalPath)) {
      throw new Error('EXPORT_FILE_EXISTS');
    }

    const tmpPath = path.join(
      this.#exportDir,
      `${safeName}.tmp.${String(process.pid)}.${randomBytes(4).toString('hex')}.mp4`,
    );
    const fps = `${String(input.metadata.defaultTimebase.rateNumerator)}/${String(input.metadata.defaultTimebase.rateDenominator)}`;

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

    this.#activeJobId = jobId;
    const stageDir = path.join(this.#exportDir, `.render-stage-${jobId}`);
    const run = (async (): Promise<ExportJobState> => {
      try {
        // Pre-export original-media SHA-256 verification (originals only, never proxies).
        for (const [srcPath, expectedSha] of referencedOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (controller.signal.aborted) throw new Error('EXPORT_CANCELLED');
          if (!ok) throw new Error(`ORIGINAL_MEDIA_CHANGED:${path.basename(srcPath)}`);
        }

        // Create an immutable revision-bound render workspace so concurrent edits to the live
        // project directory cannot mutate the composition being rendered.
        fs.mkdirSync(path.join(stageDir, '.openfilm'), { recursive: true });
        fs.writeFileSync(path.join(stageDir, '.openfilm', 'opened'), '');
        const stageFilmHtmlPath = path.join(stageDir, 'film.html');
        fs.writeFileSync(stageFilmHtmlPath, input.filmHtml, 'utf8');

        // Link referenced originals via Gate 2 media-links without copying original media.
        const mediaLinks: Record<string, string> = {};
        for (const asset of input.metadata.assets) {
          if (referencedOriginals.has(asset.locator)) {
            mediaLinks[asset.aliasPath] = asset.locator;
          }
        }
        fs.writeFileSync(
          path.join(stageDir, '.openfilm', 'media-links.json'),
          JSON.stringify(mediaLinks, null, 2),
          'utf8',
        );

        await this.#renderer({
          projectDir: stageDir,
          filmHtmlPath: stageFilmHtmlPath,
          outputPath: tmpPath,
          fps,
          signal: controller.signal,
          onProgress: (progress) => {
            if (record.state.status === 'running') {
              record.state = { ...record.state, progress };
            }
          },
        });

        // Post-export original-media SHA-256 verification.
        for (const [srcPath, expectedSha] of referencedOriginals) {
          const ok = await verifyFileSha256(srcPath, expectedSha, controller.signal);
          if (!ok) {
            throw new Error(`ORIGINAL_MEDIA_MODIFIED_DURING_EXPORT:${path.basename(srcPath)}`);
          }
        }

        if (!fs.existsSync(tmpPath)) {
          throw new Error('OPENFILM_OUTPUT_MISSING');
        }
        if (this.#validateOutput) {
          await validateExportedMp4(tmpPath, { signal: controller.signal });
        }
        if (fs.existsSync(finalPath)) {
          throw new Error('EXPORT_FILE_EXISTS');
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
      } finally {
        try {
          fs.rmSync(stageDir, { recursive: true, force: true });
        } catch {
          // Ignore stage cleanup errors.
        }
        if (this.#activeJobId === jobId) {
          this.#activeJobId = null;
        }
        this.#pruneCompletedJobs();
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

  async cancelAllAndWait(): Promise<void> {
    const active: Promise<ExportJobState>[] = [];
    for (const record of this.#jobs.values()) {
      if (record.state.status === 'running') {
        record.controller.abort();
        active.push(record.promise);
      }
    }
    await Promise.allSettled(active);
  }
}
