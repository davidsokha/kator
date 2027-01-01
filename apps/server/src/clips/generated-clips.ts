import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DiagnosticLocalTaskErrorCode,
  MediaAssetRecord,
  ProjectMetadata,
} from '@kator/contracts';
import { editFrameGrid, joinFrames } from '../agent/edit-frames.js';
import type { ContactSheetResult } from '../agent/media-context.js';
import type { DiagnosticEventInput } from '../diagnostics/diagnostics-store.js';
import { WaitingJobs } from '../agent/waiting-jobs.js';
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
export const MAX_CLIP_PREVIEW_FRAMES = 6;
const MIN_CLIP_SECONDS = 0.1;
const PREVIEW_TIMEOUT_MS = 60_000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_BYTES = 24 * 1024 * 1024;
/** Larger frames are drawn with this many pixels and enlarged by the exporter. */
const MAX_FRAME_PIXELS = 1920 * 1080;
const TOTAL_TIMEOUT_MS = 15 * 60_000;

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
  readonly previewAt?: readonly number[];
}

export interface ClipPreviewObserver {
  readonly onStill: (name: string, png: Buffer) => void;
  readonly onReady: (clip: MadeClip) => void;
  readonly onProgress: (name: string, fraction: number | null) => void;
}

export interface ClipPreviewResult extends ContactSheetResult {
  readonly preview: true;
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
  const rawPreview = args['previewAt'];
  if (rawPreview !== undefined) {
    if (
      !Array.isArray(rawPreview) ||
      rawPreview.length < 1 ||
      rawPreview.length > MAX_CLIP_PREVIEW_FRAMES ||
      !rawPreview.every(
        (item): item is number =>
          typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= seconds,
      )
    ) {
      throw refuse(
        `previewAt must be 1 to ${String(MAX_CLIP_PREVIEW_FRAMES)} times in seconds between 0 and ${String(seconds)}`,
      );
    }
    const sorted = [...new Set(rawPreview.map((t) => Number(t.toFixed(3))))].sort((a, b) => a - b);
    return { html, name, seconds, previewAt: sorted };
  }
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
  const gop = String(Math.max(1, Math.round(timebase.rateNumerator / timebase.rateDenominator)));
  const child = spawn(
    resolveRuntimeTool('ffmpeg'),
    [
      ...['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', rate, '-c:v', 'png'],
      ...['-i', 'pipe:0', '-an', '-map_metadata', '-1', '-fflags', '+bitexact'],
      '-vf',
      `scale=${String(size.width)}:${String(size.height)}:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv420p`,
      ...[
        '-c:v',
        'libx264',
        '-preset',
        'medium',
        '-crf',
        '14',
        '-g',
        gop,
        '-bf',
        '0',
        ...colour,
        '-color_range',
        'tv',
      ],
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
  private readonly jobs: WaitingJobs<MadeClip>;

  constructor(
    private readonly models: LocalModelManager | undefined,
    waitMs?: number,
    private readonly onDiagnostic?: (event: DiagnosticEventInput) => void,
  ) {
    this.jobs = new WaitingJobs(
      'Still drawing. Call make_clip again with only this jobId to wait for it.',
      waitMs,
    );
  }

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

  /** Downloads and verifies the sandboxed browser used by `make_clip`, once user consent is granted. */
  async install(): Promise<{
    readonly status: 'already_installed' | 'installed';
    readonly downloadMb?: number;
  }> {
    if (await this.browser()) {
      return { status: 'already_installed' };
    }
    const offered = clipBrowserPackage();
    if (!offered) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Generated clips are not available on this kind of computer. Tell the user.',
        503,
      );
    }
    if (!this.models) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Generated clips cannot be installed in this runtime. Tell the user to open Settings -> Local AI -> Generated clips.',
        503,
      );
    }
    await this.models.installDownload(CLIP_BROWSER_ID, true);
    if (!(await this.browser())) {
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        'Generated clips finished downloading, but the browser could not be verified.',
        503,
      );
    }
    return {
      status: 'installed',
      downloadMb: Math.round((offered.downloadBytes ?? offered.totalBytes) / 1e6),
    };
  }

  async make(input: {
    readonly request: ClipRequest;
    readonly metadata: ProjectMetadata;
    readonly stage: { readonly width: number; readonly height: number };
    readonly mediaDir: string;
    readonly observer?: ClipPreviewObserver | undefined;
    readonly signal?: AbortSignal | undefined;
  }) {
    const { request, metadata, mediaDir } = input;
    const executable = await this.browser();
    if (!executable) {
      this.onDiagnostic?.({
        type: 'local_ai.task.failed',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'failure',
        localTaskErrorCode: 'CLIP_BROWSER_UNAVAILABLE',
        durationMs: 0,
      });
      const offered = clipBrowserPackage();
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        offered
          ? `Generated clips need a browser that is not installed yet (about ${String(Math.round((offered.downloadBytes ?? offered.totalBytes) / 1e6))} MB, from Google). In Kator's chat you can call install_local_model with modelId "clip-browser" to download it with user approval, or tell the user to install it in Settings → Local AI → Generated clips.`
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
    return this.jobs.run(
      jobId,
      (signal, progress) =>
        this.draw(
          {
            request,
            html,
            width,
            height,
            timebase,
            mediaDir,
            executable,
            observer: input.observer,
          },
          signal,
          progress,
        ),
      input.signal,
    );
  }

  /** Renders only the requested `previewAt` timestamps as a fast JPEG contact sheet without saving a clip. */
  async preview(input: {
    readonly request: ClipRequest;
    readonly metadata: ProjectMetadata;
    readonly stage: { readonly width: number; readonly height: number };
    readonly signal?: AbortSignal | undefined;
    readonly observer?: ClipPreviewObserver | undefined;
  }): Promise<ClipPreviewResult> {
    const { request, metadata } = input;
    const previewAt = request.previewAt;
    if (!previewAt || previewAt.length === 0) {
      throw refuse('previewAt must contain at least one timestamp');
    }
    const executable = await this.browser();
    if (!executable) {
      const offered = clipBrowserPackage();
      throw new ServerOperationError(
        'PROVIDER_UNAVAILABLE',
        offered
          ? `Generated clips need a browser that is not installed yet (about ${String(Math.round((offered.downloadBytes ?? offered.totalBytes) / 1e6))} MB, from Google). In Kator's chat you can call install_local_model with modelId "clip-browser" to download it with user approval, or tell the user to install it in Settings → Local AI → Generated clips.`
          : 'Generated clips are not available on this kind of computer. Tell the user.',
        503,
      );
    }
    const { width, height } = input.stage;
    const html = withProjectImages(request.html, metadata.assets);
    const grid = editFrameGrid(previewAt.length, { width, height });
    const scale = Math.min(1, grid.tileWidth / width, grid.tileHeight / height);
    const timeout = AbortSignal.timeout(PREVIEW_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-clip-preview-'));
    try {
      const pictures = new Set<string>();
      let notes: readonly string[] = [];
      const tiles: Record<string, unknown>[] = [];
      await withClipPage(
        {
          html,
          executable,
          width,
          height,
          scale,
          signal,
          fontScript: pageFontScript(request.html),
        },
        async (page) => {
          for (let index = 0; index < previewAt.length; index += 1) {
            const seconds = previewAt[index]!;
            const png = await page.frame(seconds * 1000);
            // The second sample usually shows the scene after its entrance.
            if (index === Math.min(1, previewAt.length - 1)) {
              input.observer?.onStill(request.name, png);
            }
            if (pictures.size < 2) pictures.add(createHash('sha1').update(png).digest('hex'));
            fs.writeFileSync(path.join(work, `${String(index).padStart(2, '0')}.png`), png);
            tiles.push({
              cell: index,
              row: Math.floor(index / grid.cols),
              col: index % grid.cols,
              seconds,
            });
          }
          notes = page.messages();
        },
      );
      const image = await joinFrames(work, grid, signal);
      const still =
        previewAt.length > 1 && pictures.size === 1
          ? ['Nothing moves: every previewed frame is the same']
          : [];
      const allNotes = [...still, ...notes];
      return {
        preview: true,
        legend: {
          preview: true,
          name: request.name,
          seconds: request.seconds,
          grid: { ...grid, order: 'row-major, left to right then top to bottom' },
          tiles,
          ...(allNotes.length ? { notes: allNotes } : {}),
          note: 'Still preview only — no video clip was saved. Inspect framing, colors, contrast, and motion across timestamps, fix any issues, then call make_clip without previewAt to render the full clip.',
        },
        image: { mimeType: 'image/jpeg', base64: image.toString('base64') },
      };
    } catch (error) {
      throw clipFailure(error);
    } finally {
      await fs.promises
        .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined);
    }
  }

  /** Waits for a clip that an earlier call left running. */
  resume(jobId: unknown, signal?: AbortSignal) {
    return this.jobs.resume(jobId, signal);
  }

  /** Stops everything, when Kator closes. */
  close(): void {
    this.jobs.close();
  }

  private async draw(
    input: {
      readonly request: ClipRequest;
      readonly html: string;
      readonly width: number;
      readonly height: number;
      readonly timebase: ProjectMetadata['defaultTimebase'];
      readonly mediaDir: string;
      readonly executable: string;
      readonly observer: ClipPreviewObserver | undefined;
    },
    stopped: AbortSignal,
    progress: (fraction: number) => void,
  ): Promise<MadeClip> {
    const { request, width, height, timebase, mediaDir, observer } = input;
    const frames = Math.max(
      1,
      Math.round((request.seconds * timebase.rateNumerator) / timebase.rateDenominator),
    );
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]);
    fs.mkdirSync(mediaDir, { recursive: true });
    const dir = resolveContainedPath(mediaDir, GENERATED_CLIPS_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const work = fs.mkdtempSync(path.join(dir, '.making-'));
    const scale = Math.min(1, Math.sqrt(MAX_FRAME_PIXELS / (width * height)));
    // H.264 needs even sides, and the page's own ratio must stay the stage's.
    const even = (side: number) => Math.max(2, Math.round((side * scale) / 2) * 2);
    const size = { width: even(width), height: even(height) };
    const startPerf = performance.now();
    try {
      observer?.onProgress(request.name, 0);
      const target = path.join(work, 'clip.mp4');
      const pictures = new Set<string>();
      let notes: readonly string[] = [];
      const stillFrame = Math.min(
        frames - 1,
        Math.round(timebase.rateNumerator / timebase.rateDenominator / 2),
      );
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
              if (index === stillFrame) observer?.onStill(request.name, png);
              await write(png);
              const fraction = (index + 1) / frames;
              progress(fraction);
              observer?.onProgress(request.name, fraction);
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
      this.onDiagnostic?.({
        type: 'local_ai.task.completed',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'success',
        durationMs: Math.max(0, Math.round(performance.now() - startPerf)),
      });
      const clip: MadeClip = {
        mediaId: `made-${hash}`,
        name: request.name,
        seconds: (frames * timebase.rateDenominator) / timebase.rateNumerator,
        sourceOutTicks: String(frames),
        ...size,
        ...(notes.length + still.length ? { notes: [...still, ...notes] } : {}),
      };
      observer?.onReady(clip);
      return clip;
    } catch (error) {
      const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
      const cancelled =
        stopped.aborted || (error instanceof ClipPageError && error.problem === 'stopped');
      const timedOut = !stopped.aborted && signal.aborted;
      const localTaskErrorCode: DiagnosticLocalTaskErrorCode = cancelled
        ? 'CLIP_CANCELLED'
        : timedOut
          ? 'CLIP_TIMEOUT'
          : 'CLIP_RENDER_FAILED';
      this.onDiagnostic?.(
        cancelled
          ? {
              type: 'local_ai.task.cancelled',
              taskKind: 'generated_clip',
              modelId: 'clip-browser',
              outcome: 'cancelled',
              durationMs,
            }
          : {
              type: 'local_ai.task.failed',
              taskKind: 'generated_clip',
              modelId: 'clip-browser',
              outcome: 'failure',
              localTaskErrorCode,
              durationMs,
            },
      );
      throw clipFailure(error);
    } finally {
      observer?.onProgress(request.name, null);
      await fs.promises
        .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined);
    }
  }
}
