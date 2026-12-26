import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetRecord, ProjectMetadata } from '@kator/contracts';
import type { LocalModelManager } from '../local-models.js';
import { sha256FileAsync } from '../media-import.js';
import { ServerOperationError } from '../project/project-manager.js';
import { resolveRuntimeTool } from '../runtime-tools.js';
import { resolveContainedPath } from '../security.js';
import { CLIP_BROWSER_ID, clipBrowserBinary, clipBrowserPackage } from './clip-browser.js';
import { pageFontScript } from './clip-fonts.js';
import { ClipPageError, withClipPage } from './clip-page.js';

/** Folder in the project's own media with each generated clip and the page it was made from. */
export const GENERATED_CLIPS_DIR = 'generated-clips';
/** An agent must be able to read a page back in one reply of its tools. */
export const MAX_CLIP_PAGE_BYTES = 24 * 1024;
export const MAX_CLIP_SECONDS = 30;
const MIN_CLIP_SECONDS = 0.1;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_BYTES = 24 * 1024 * 1024;
/** Larger frames are drawn with this many pixels and enlarged by the exporter. */
const MAX_FRAME_PIXELS = 1920 * 1080;
const TOTAL_TIMEOUT_MS = 15 * 60_000;
/** Clients allow about a minute for one call. */
const WAIT_MS = 45_000;
const REMEMBERED_JOBS = 20;

const MEDIA_ID = /^made-([a-f0-9]{64})$/;
const IMAGE_REFERENCE = /kator-media:([A-Za-z0-9._-]{1,128})/g;
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export const generatedClipHash = (mediaId: string): string | null =>
  MEDIA_ID.exec(mediaId)?.[1] ?? null;

const refuse = (message: string, status = 400) =>
  new ServerOperationError('UNSUPPORTED_MUTATION', message, status);

const clipFile = (mediaDir: string, hash: string, extension: string) =>
  resolveContainedPath(mediaDir, `${GENERATED_CLIPS_DIR}/${hash}${extension}`);

/** The kept video of a generated clip and the name its agent gave it. */
export function keptGeneratedClip(mediaDir: string, hash: string) {
  // A project gets the folder with its first clip.
  if (!fs.existsSync(mediaDir)) return null;
  const file = clipFile(mediaDir, hash, '.mp4');
  if (!fs.existsSync(file)) return null;
  let name = '';
  try {
    name = clipName(fs.readFileSync(clipFile(mediaDir, hash, '.txt'), 'utf8'));
  } catch {
    // Only the label is missing.
  }
  return { file, name };
}

/** `get_clip_page`: the page a clip was made from, so that an agent can change it. */
export function readClipPage(mediaDir: string, mediaId: unknown) {
  const hash = typeof mediaId === 'string' ? generatedClipHash(mediaId) : null;
  const file = hash && fs.existsSync(mediaDir) && clipFile(mediaDir, hash, '.html');
  if (!file || !fs.existsSync(file)) {
    throw new ServerOperationError('MISSING_ASSET', 'That is not a generated clip', 404);
  }
  return { mediaId, html: fs.readFileSync(file, 'utf8') };
}

function clipName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ') : '';
  return name.trim().slice(0, 80);
}

export interface ClipRequest {
  readonly html: string;
  readonly name: string;
  readonly seconds: number;
}

export function parseClipRequest(args: Readonly<Record<string, unknown>>): ClipRequest {
  const { html, seconds } = args;
  if (typeof html !== 'string' || !html.trim()) throw refuse('make_clip needs html');
  if (Buffer.byteLength(html) > MAX_CLIP_PAGE_BYTES) {
    throw refuse(`html can be at most ${String(MAX_CLIP_PAGE_BYTES / 1024)} KB`);
  }
  if (
    typeof seconds !== 'number' ||
    !(seconds >= MIN_CLIP_SECONDS && seconds <= MAX_CLIP_SECONDS)
  ) {
    throw refuse(`seconds must be from ${String(MIN_CLIP_SECONDS)} to ${String(MAX_CLIP_SECONDS)}`);
  }
  const name = clipName(args['name']);
  if (!name) throw refuse('make_clip needs a short name');
  return { html, name, seconds };
}

/** Puts the project's own pictures into the page: it cannot open files itself. */
function withProjectImages(html: string, assets: readonly MediaAssetRecord[]): string {
  const images = new Map<string, string>();
  let total = 0;
  return html.replace(IMAGE_REFERENCE, (_match, assetId: string) => {
    const known = images.get(assetId);
    if (known) return known;
    const asset = assets.find((item) => item.assetId === assetId);
    const type = asset && IMAGE_TYPES[path.extname(asset.locator).toLowerCase()];
    if (!type) {
      throw new ServerOperationError(
        'MISSING_ASSET',
        `kator-media:${assetId} is not a PNG, JPEG or WebP picture of this project`,
        404,
      );
    }
    let size: number;
    try {
      size = fs.statSync(asset.locator).size;
    } catch {
      throw new ServerOperationError('MISSING_ASSET', 'A picture in the page is missing', 404);
    }
    total += size;
    if (size > MAX_IMAGE_BYTES || total > MAX_IMAGES_BYTES) {
      throw refuse('The pictures in the page are too large (8 MB each, 24 MB together)');
    }
    const url = `data:${type};base64,${fs.readFileSync(asset.locator).toString('base64')}`;
    images.set(assetId, url);
    return url;
  });
}

/** Writes PNG frames into an H.264 file with the same colours the exporter works in. */
async function encodeFrames(
  target: string,
  timebase: ProjectMetadata['defaultTimebase'],
  size: { readonly width: number; readonly height: number },
  frames: (write: (png: Buffer) => Promise<void>) => Promise<void>,
): Promise<void> {
  const colour = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  const rate = `${String(timebase.rateNumerator)}/${String(timebase.rateDenominator)}`;
  const child = spawn(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', rate, '-c:v', 'png'],
      ...['-i', 'pipe:0', '-an', '-map_metadata', '-1', '-fflags', '+bitexact'],
      '-vf',
      `scale=${String(size.width)}:${String(size.height)}:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p`,
      ...['-c:v', 'libx264', '-preset', 'medium', '-crf', '14', ...colour, '-color_range', 'tv'],
      ...['-movflags', '+faststart', '-f', 'mp4', target],
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true },
  );
  const input = child.stdin;
  const failed = new ServerOperationError('PROVIDER_UNAVAILABLE', 'The clip was not saved', 503);
  const done = new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(failed));
    child.once('close', (code) => (code === 0 ? resolve() : reject(failed)));
  });
  done.catch(() => undefined);
  input.on('error', () => undefined);
  try {
    await frames(async (png) => {
      if (!input.write(png)) await Promise.race([once(input, 'drain'), done]);
    });
    input.end();
    await done;
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}

interface MadeClip {
  readonly mediaId: string;
  readonly name: string;
  readonly seconds: number;
  readonly sourceOutTicks: string;
  readonly width: number;
  readonly height: number;
  readonly notes?: readonly string[];
}

interface Job {
  readonly result: Promise<MadeClip>;
  readonly frames: number;
  drawn: number;
  waiting: number;
  settled: boolean;
  readonly controller: AbortController;
}

function clipFailure(error: unknown): unknown {
  if (!(error instanceof ClipPageError)) return error;
  if (error.problem === 'sandbox') {
    return new ServerOperationError(
      'PROVIDER_UNAVAILABLE',
      'This computer blocks the sandbox that generated clips need. On Ubuntu an administrator can allow it once; the steps are in docs/generated-clips.md. Tell the user.',
      503,
    );
  }
  if (error.problem === 'stopped') {
    return new ServerOperationError('PROVIDER_UNAVAILABLE', 'Drawing the clip was stopped', 409);
  }
  return new ServerOperationError(
    error.problem === 'start' ? 'PROVIDER_UNAVAILABLE' : 'UNSUPPORTED_MUTATION',
    error.message,
    error.problem === 'start' ? 503 : 422,
  );
}

/** Makes clips from pages, one at a time. A page asked for twice is drawn once. */
export class GeneratedClipMaker {
  private readonly jobs = new Map<string, Job>();
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly models: LocalModelManager | undefined,
    private readonly waitMs = WAIT_MS,
  ) {}

  /** The checked browser on this computer, or null. */
  async browser(): Promise<string | null> {
    // For working on Kator: a browser the system already allows to use its sandbox.
    const own = process.env['KATOR_CLIP_BROWSER'];
    if (own) return fs.existsSync(own) ? own : null;
    if (!clipBrowserPackage()) return null;
    const file = await this.models?.installedFile(CLIP_BROWSER_ID, clipBrowserBinary());
    if (!file) return null;
    // Installed packages are plain files; this one is a program.
    if (process.platform !== 'win32') fs.chmodSync(file, 0o700);
    return file;
  }

  async make(input: {
    readonly request: ClipRequest;
    readonly metadata: ProjectMetadata;
    readonly stage: { readonly width: number; readonly height: number };
    readonly mediaDir: string;
    readonly signal?: AbortSignal | undefined;
  }) {
    const { request, metadata, mediaDir } = input;
    const executable = await this.browser();
    if (!executable) {
      const offered = clipBrowserPackage();
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        offered
          ? `Generated clips need a browser that is not installed yet. Tell the user to open Settings → Local AI → Generated clips and download it (about ${String(Math.round((offered.downloadBytes ?? offered.totalBytes) / 1e6))} MB, from Google), then ask again.`
          : 'Generated clips are not available on this kind of computer. Tell the user.',
        503,
      );
    }
    const { width, height } = input.stage;
    const { defaultTimebase: timebase } = metadata;
    const html = withProjectImages(request.html, metadata.assets);
    const jobId = createHash('sha256')
      .update(
        JSON.stringify([mediaDir, html, request.seconds, request.name, width, height, timebase]),
      )
      .digest('hex')
      .slice(0, 16);
    let job = this.jobs.get(jobId);
    if (!job) {
      job = this.start(jobId, {
        ...{ request, html, width, height, timebase, mediaDir, executable },
      });
    }
    return this.wait(jobId, job, input.signal);
  }

  /** Waits for a clip that an earlier call left running. */
  async resume(jobId: unknown, signal?: AbortSignal) {
    const job = typeof jobId === 'string' ? this.jobs.get(jobId) : undefined;
    if (!job) throw new ServerOperationError('MISSING_ASSET', 'Unknown clip job', 404);
    return this.wait(jobId as string, job, signal);
  }

  /** Stops everything, when Kator closes. */
  close(): void {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  private async wait(jobId: string, job: Job, signal?: AbortSignal) {
    const done = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    job.waiting += 1;
    try {
      const made = await Promise.race([
        job.result,
        new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), this.waitMs))),
        new Promise<never>((_resolve, reject) => {
          const stop = () =>
            reject(new ServerOperationError('PROVIDER_UNAVAILABLE', 'The turn was stopped', 409));
          if (signal?.aborted) stop();
          signal?.addEventListener('abort', stop, { once: true, signal: done.signal });
        }),
      ]);
      if (made) return { status: 'completed' as const, ...made };
      return {
        status: 'running' as const,
        jobId,
        percent: Math.floor((100 * job.drawn) / job.frames),
        note: 'Still drawing. Call make_clip again with only this jobId to wait for it.',
      };
    } finally {
      clearTimeout(timer);
      done.abort();
      job.waiting -= 1;
      // A stopped turn stops its work, unless another call wants the same clip.
      if (signal?.aborted && job.waiting === 0 && !job.settled) {
        job.controller.abort();
        this.jobs.delete(jobId);
      }
    }
  }

  private start(
    jobId: string,
    input: {
      readonly request: ClipRequest;
      readonly html: string;
      readonly width: number;
      readonly height: number;
      readonly timebase: ProjectMetadata['defaultTimebase'];
      readonly mediaDir: string;
      readonly executable: string;
    },
  ): Job {
    const { rateNumerator, rateDenominator } = input.timebase;
    const frames = Math.max(
      1,
      Math.round((input.request.seconds * rateNumerator) / rateDenominator),
    );
    const controller = new AbortController();
    const result = this.last.then(() => this.draw(input, frames, job, controller.signal));
    const job: Job = { result, frames, drawn: 0, waiting: 0, settled: false, controller };
    const settle = () => {
      job.settled = true;
    };
    this.last = result.then(settle, () => {
      settle();
      // A failed page may be asked for again, for example after the browser was allowed.
      if (this.jobs.get(jobId) === job) this.jobs.delete(jobId);
    });
    this.jobs.set(jobId, job);
    for (const [id, old] of this.jobs) {
      if (this.jobs.size <= REMEMBERED_JOBS) break;
      if (old.settled) this.jobs.delete(id);
    }
    return job;
  }

  private async draw(
    input: Parameters<GeneratedClipMaker['start']>[1],
    frames: number,
    job: Job,
    stopped: AbortSignal,
  ): Promise<MadeClip> {
    const { request, width, height, timebase, mediaDir } = input;
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]);
    fs.mkdirSync(mediaDir, { recursive: true });
    const dir = resolveContainedPath(mediaDir, GENERATED_CLIPS_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const work = fs.mkdtempSync(path.join(dir, '.making-'));
    const scale = Math.min(1, Math.sqrt(MAX_FRAME_PIXELS / (width * height)));
    // H.264 needs even sides, and the page's own ratio must stay the stage's.
    const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
    const size = { width: even(width), height: even(height) };
    try {
      const target = path.join(work, 'clip.mp4');
      const pictures = new Set<string>();
      let notes: readonly string[] = [];
      await encodeFrames(target, timebase, size, (write) =>
        withClipPage(
          {
            ...{ html: input.html, executable: input.executable, width, height, scale, signal },
            // Looked for in the page as it was written, not in the data of its pictures.
            fontScript: pageFontScript(request.html),
          },
          async (page) => {
            for (let index = 0; index < frames; index += 1) {
              const ms = (index * 1000 * timebase.rateDenominator) / timebase.rateNumerator;
              const png = await page.frame(ms);
              if (pictures.size < 2) pictures.add(createHash('sha1').update(png).digest('hex'));
              await write(png);
              job.drawn = index + 1;
            }
            notes = page.messages();
          },
        ),
      );
      const hash = await sha256FileAsync(target);
      const kept = clipFile(mediaDir, hash, '.mp4');
      fs.writeFileSync(clipFile(mediaDir, hash, '.html'), request.html, { mode: 0o600 });
      fs.writeFileSync(clipFile(mediaDir, hash, '.txt'), request.name, { mode: 0o600 });
      if (!fs.existsSync(kept)) fs.renameSync(target, kept);
      const still =
        frames > 1 && pictures.size === 1 ? ['Nothing moves: every frame is the same'] : [];
      return {
        mediaId: `made-${hash}`,
        name: request.name,
        seconds: (frames * timebase.rateDenominator) / timebase.rateNumerator,
        sourceOutTicks: String(frames),
        ...size,
        ...(notes.length + still.length ? { notes: [...still, ...notes] } : {}),
      };
    } catch (error) {
      throw clipFailure(error);
    } finally {
      await fs.promises
        .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined);
    }
  }
}
