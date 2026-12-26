import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { rationalTimeToSeconds } from '@kator/core';
import { derivableMediaType, type MediaGrantSigner } from './media-access.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import {
  FRAMES_ALGORITHM_VERSION,
  coverArgs,
  filmstripArgs,
  isValidFilmstripFrameCount,
  thumbnailArgs,
} from './media-frames-args.js';

/**
 * Preview frames for project assets: a small thumbnail per video or image and a filmstrip sprite
 * per video, made with ffmpeg on request and kept on disk in a Kator-owned folder under the
 * machine-local runtime directory (never in the project folder and never next to originals).
 *
 * Access uses the same per-asset grant as the media route. Originals are only read. Work is
 * bounded: a few ffmpeg processes at once, a short queue, a timeout and an output cap per job, and
 * every running process is killed when the server closes. Nothing here creates a project revision,
 * and nothing is logged.
 */

/** Matches `/api/projects/<projectId>/media/<assetId>/(thumbnail|filmstrip)`. */
export const MEDIA_FRAMES_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/(thumbnail|filmstrip)$/;

/** Marks a folder as holding only Kator-made preview frames; cleanup refuses folders without it. */
export const FRAMES_CACHE_MARKER = '.kator-derived-frames';
const MARKER_TEXT = 'Kator preview frames. Disposable: Kator regenerates these from originals.\n';
/** Cache files and their temporaries. Cleanup deletes nothing that does not match. */
const OWNED_FILE = /^[0-9a-f]{32}-(?:thumb|cover|strip\d{1,2})\.jpg(?:\.[0-9a-f]{16}\.tmp)?$/;

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export type MediaFrameRequest =
  | { readonly kind: 'thumbnail' }
  /** A picture for a project's card, `aspect` wide for its height; `seconds` picks the time. */
  | { readonly kind: 'cover'; readonly seconds: number; readonly aspect: number }
  | { readonly kind: 'filmstrip'; readonly frames: number };

type AssetRecord = ProjectMetadata['assets'][number];

/** A request that cannot be answered with frames; carries the HTTP status and error code. */
export class MediaFramesError extends Error {
  override readonly name = 'MediaFramesError';
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

export interface MediaFrameServiceOptions {
  /** Kator-owned folder for cached frames; null keeps no cache on disk. */
  readonly cacheDir: string | null;
  readonly ffmpegPath?: string;
  readonly maxConcurrent?: number;
  readonly maxQueued?: number;
  readonly thumbnailTimeoutMs?: number;
  readonly filmstripTimeoutMs?: number;
  readonly maxCacheFiles?: number;
  readonly maxCacheBytes?: number;
}

export class MediaFrameService {
  readonly #cacheDir: string | null;
  readonly #ffmpeg: string;
  readonly #maxConcurrent: number;
  readonly #maxQueued: number;
  readonly #thumbnailTimeoutMs: number;
  readonly #filmstripTimeoutMs: number;
  readonly #maxCacheFiles: number;
  readonly #maxCacheBytes: number;
  readonly #children = new Set<ChildProcess>();
  readonly #inflight = new Map<string, Promise<Buffer>>();
  readonly #waiting: { resolve: () => void; reject: (err: Error) => void }[] = [];
  #running = 0;
  #closed = false;

  constructor(options: MediaFrameServiceOptions) {
    this.#cacheDir = options.cacheDir ? path.resolve(options.cacheDir) : null;
    this.#ffmpeg = options.ffmpegPath ?? resolveRuntimeTool('ffmpeg');
    this.#maxConcurrent = options.maxConcurrent ?? 2;
    this.#maxQueued = options.maxQueued ?? 32;
    this.#thumbnailTimeoutMs = options.thumbnailTimeoutMs ?? 15_000;
    this.#filmstripTimeoutMs = options.filmstripTimeoutMs ?? 60_000;
    this.#maxCacheFiles = options.maxCacheFiles ?? 512;
    this.#maxCacheBytes = options.maxCacheBytes ?? 256 * 1024 * 1024;
  }

  /** ffmpeg processes currently running for this service. */
  get activeProcesses(): number {
    return this.#children.size;
  }

  /** JPEG bytes for the asset, from the cache or made now. Throws `MediaFramesError`. */
  async get(asset: AssetRecord, request: MediaFrameRequest): Promise<Buffer> {
    if (this.#closed) throw new MediaFramesError(503, 'SHUTTING_DOWN');
    const type = derivableMediaType(asset) ?? '';
    const isVideo = type.startsWith('video/');
    if (!(isVideo || (request.kind !== 'filmstrip' && type.startsWith('image/')))) {
      throw new MediaFramesError(404, 'NOT_FOUND');
    }
    if (request.kind === 'filmstrip' && !isValidFilmstripFrameCount(request.frames)) {
      throw new MediaFramesError(400, 'INVALID_FRAMES');
    }
    if (
      request.kind === 'cover' &&
      !(Number.isFinite(request.seconds) && request.seconds >= 0 && request.aspect > 0)
    ) {
      throw new MediaFramesError(400, 'INVALID_FRAMES');
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(asset.locator);
      if (!stat.isFile()) throw new Error('not a regular file');
    } catch {
      throw new MediaFramesError(404, 'MEDIA_UNAVAILABLE');
    }
    const durationSeconds = rationalTimeToSeconds(asset.duration);
    if (isVideo && !(Number.isFinite(durationSeconds) && durationSeconds > 0)) {
      throw new MediaFramesError(422, 'FRAMES_UNAVAILABLE');
    }

    // Keyed by the verified content fingerprint and the algorithm and settings; size and mtime
    // only add a cheap hint that the file changed since import.
    const variant =
      request.kind === 'thumbnail'
        ? 'thumb'
        : request.kind === 'cover'
          ? 'cover'
          : `strip${String(request.frames)}`;
    const key = createHash('sha256')
      .update(
        [
          `v${String(FRAMES_ALGORITHM_VERSION)}`,
          asset.assetId,
          asset.sha256,
          String(stat.size),
          String(stat.mtimeMs),
          variant,
          ...(request.kind === 'cover'
            ? [request.seconds.toFixed(3), request.aspect.toFixed(4)]
            : []),
        ].join('\0'),
      )
      .digest('hex')
      .slice(0, 32);
    const fileName = `${key}-${variant}.jpg`;

    const cached = this.#readCache(fileName);
    if (cached) return cached;

    let pending = this.#inflight.get(fileName);
    if (!pending) {
      const args =
        request.kind === 'filmstrip'
          ? filmstripArgs(asset.locator, request.frames, durationSeconds)
          : request.kind === 'cover'
            ? coverArgs(asset.locator, isVideo ? request.seconds : null, request.aspect)
            : thumbnailArgs(asset.locator, isVideo ? Math.min(0.5, durationSeconds / 2) : null);
      const timeout =
        request.kind === 'filmstrip' ? this.#filmstripTimeoutMs : this.#thumbnailTimeoutMs;
      pending = this.#withSlot(() => this.#render(args, timeout))
        .then((jpeg) => {
          this.#writeCache(fileName, jpeg);
          return jpeg;
        })
        .finally(() => this.#inflight.delete(fileName));
      this.#inflight.set(fileName, pending);
    }
    return pending;
  }

  /** Stops new work, refuses queued work and kills every running ffmpeg process. */
  close(): void {
    this.#closed = true;
    for (const waiter of this.#waiting.splice(0)) {
      waiter.reject(new MediaFramesError(503, 'SHUTTING_DOWN'));
    }
    for (const child of this.#children) child.kill('SIGKILL');
  }

  async #withSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#maxConcurrent) {
      if (this.#waiting.length >= this.#maxQueued) throw new MediaFramesError(503, 'BUSY');
      await new Promise<void>((resolve, reject) => this.#waiting.push({ resolve, reject }));
    }
    if (this.#closed) throw new MediaFramesError(503, 'SHUTTING_DOWN');
    this.#running += 1;
    try {
      return await task();
    } finally {
      this.#running -= 1;
      this.#waiting.shift()?.resolve();
    }
  }

  #render(args: string[], timeoutMs: number): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const unavailable = () => reject(new MediaFramesError(422, 'FRAMES_UNAVAILABLE'));
      // Arguments only, no shell; the input is the absolute path of a registered asset.
      const child = spawn(this.#ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      this.#children.add(child);
      const chunks: Buffer[] = [];
      let total = 0;
      let overflow = false;
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.stdout?.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_OUTPUT_BYTES) {
          overflow = true;
          child.kill('SIGKILL');
          return;
        }
        chunks.push(chunk);
      });
      child.on('error', () => {
        clearTimeout(timer);
        this.#children.delete(child);
        unavailable();
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        this.#children.delete(child);
        if (this.#closed) {
          reject(new MediaFramesError(503, 'SHUTTING_DOWN'));
          return;
        }
        const jpeg = Buffer.concat(chunks);
        // A JPEG starts with FF D8; anything else is not served.
        if (code !== 0 || overflow || jpeg.length < 3 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
          unavailable();
          return;
        }
        resolve(jpeg);
      });
    });
  }

  /** True when the cache folder exists, carries the marker and is a real folder (no symlink). */
  #ownedCacheDir(create: boolean): boolean {
    const dir = this.#cacheDir;
    if (!dir) return false;
    try {
      if (create && !fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dir, FRAMES_CACHE_MARKER), MARKER_TEXT, { mode: 0o600 });
      }
      const stat = fs.lstatSync(dir);
      return stat.isDirectory() && fs.lstatSync(path.join(dir, FRAMES_CACHE_MARKER)).isFile();
    } catch {
      return false;
    }
  }

  #readCache(fileName: string): Buffer | null {
    if (!this.#cacheDir || !this.#ownedCacheDir(false)) return null;
    const file = path.join(this.#cacheDir, fileName);
    try {
      if (!fs.lstatSync(file).isFile()) return null;
      return fs.readFileSync(file);
    } catch {
      return null;
    }
  }

  /** Best effort: a failed write still serves the frames, just without caching them. */
  #writeCache(fileName: string, jpeg: Buffer): void {
    if (!this.#cacheDir || this.#closed || !this.#ownedCacheDir(true)) return;
    const target = path.join(this.#cacheDir, fileName);
    const temp = `${target}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, jpeg, { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, target);
    } catch {
      fs.rmSync(temp, { force: true });
      return;
    }
    this.prune();
  }

  /**
   * Keeps the cache within its file and byte limits by deleting the oldest frames, and removes
   * leftover temporaries. Only regular files whose names Kator generates, inside a folder carrying
   * the ownership marker, are ever deleted.
   */
  prune(): void {
    const dir = this.#cacheDir;
    if (!dir || !this.#ownedCacheDir(false)) return;
    const files: { file: string; size: number; mtimeMs: number }[] = [];
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!OWNED_FILE.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) continue;
        if (name.endsWith('.tmp')) {
          // Temporaries are renamed within milliseconds; an old one is left from a crash.
          if (Date.now() - stat.mtimeMs > 60_000) fs.rmSync(file, { force: true });
          continue;
        }
        files.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Gone already.
      }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let bytes = files.reduce((sum, item) => sum + item.size, 0);
    let count = files.length;
    for (const item of files) {
      if (count <= this.#maxCacheFiles && bytes <= this.#maxCacheBytes) break;
      try {
        fs.rmSync(item.file, { force: true });
      } catch {
        continue;
      }
      count -= 1;
      bytes -= item.size;
    }
  }
}

function reject(res: ServerResponse, status: number, code: string): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

/** Serves a thumbnail or filmstrip sprite for one registered asset, checked against its grant. */
export function serveMediaFrames(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly url: URL;
    readonly metadata: ProjectMetadata;
    readonly projectId: string;
    readonly assetId: string;
    readonly kind: 'thumbnail' | 'filmstrip';
    readonly signer: MediaGrantSigner;
    readonly service: MediaFrameService;
  },
): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    reject(res, 405, 'METHOD_NOT_ALLOWED');
    return;
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    reject(res, 403, 'FORBIDDEN_ORIGIN');
    return;
  }
  const { metadata, projectId, assetId } = input;
  if (
    projectId !== metadata.projectId ||
    !input.signer.verify(input.url.searchParams.get('grant'), projectId, assetId)
  ) {
    reject(res, 401, 'UNAUTHORIZED');
    return;
  }
  const asset = metadata.assets.find((item) => item.assetId === assetId);
  if (!asset) {
    reject(res, 404, 'NOT_FOUND');
    return;
  }
  const request: MediaFrameRequest =
    input.kind === 'thumbnail'
      ? { kind: 'thumbnail' }
      : { kind: 'filmstrip', frames: Number(input.url.searchParams.get('frames')) };

  input.service.get(asset, request).then(
    (jpeg) => {
      if (res.destroyed) return;
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'content-length': String(jpeg.length),
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        // Same reasoning as the media route: the workspace page is on another loopback port.
        'cross-origin-resource-policy': 'cross-origin',
      });
      res.end(req.method === 'HEAD' ? undefined : jpeg);
    },
    (err: unknown) => {
      if (err instanceof MediaFramesError) reject(res, err.status, err.code);
      else reject(res, 422, 'FRAMES_UNAVAILABLE');
    },
  );
}
