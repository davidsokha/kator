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
import { ClipPageError, withClipPage, type ClipPage } from './clip-page.js';
import { inkKitScript } from './ink-kit.js';
import { sceneKitScript } from './scene-kit.js';
import { isStillShot, MIN_STILL_SECONDS, smallPictures, STILL_SHOT_NOTE } from './still-shot.js';
import { sculptKitScript } from './sculpt-kit.js';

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

/** The video of a generated clip: a scene, or a subject with transparency. */
const videoFile = (mediaDir: string, hash: string) =>
  ['.mp4', '.webm']
    .map((extension) => clipFile(mediaDir, hash, extension))
    .find((file) => fs.existsSync(file));

/** The kept video of a generated clip and the name its agent gave it. */
export function keptGeneratedClip(mediaDir: string, hash: string) {
  // A project gets the folder with its first clip.
  if (!fs.existsSync(mediaDir)) return null;
  const file = videoFile(mediaDir, hash);
  if (!file) return null;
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
  const layer = videoFile(mediaDir, hash)?.endsWith('.webm') ? { layer: 'subject' as const } : {};
  return { mediaId, ...layer, html: fs.readFileSync(file, 'utf8') };
}

function clipName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ') : '';
  return name.trim().slice(0, 80);
}

export type ClipLayer = 'background' | 'subject';

export interface ClipRequest {
  readonly html: string;
  readonly name: string;
  readonly seconds: number;
  readonly previewAt?: readonly number[];
  /** Makes only this layer of a page that marks a subject. */
  readonly only?: ClipLayer;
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
  const { only } = args;
  if (only !== undefined && only !== 'background' && only !== 'subject') {
    throw refuse('only must be "background" or "subject"');
  }
  const layer = only ? { only: only as ClipLayer } : {};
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
    return { html, name, seconds, ...layer, previewAt: sorted };
  }
  return { html, name, seconds, ...layer };
}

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

/** Tells an agent of a shot in which nothing happens. Only a hint, so it never fails a clip. */
async function stillShotNotes(
  dir: string,
  times: readonly number[],
  request: ClipRequest,
  size: { readonly width: number; readonly height: number },
  signal: AbortSignal,
): Promise<string[]> {
  // A layer made alone may well stand still.
  if (request.only || request.seconds < MIN_STILL_SECONDS || times.length < 2) return [];
  try {
    const pictures = await smallPictures(path.join(dir, '%02d.png'), size, signal);
    return (await isStillShot(pictures, times)) ? [STILL_SHOT_NOTE] : [];
  } catch {
    return [];
  }
}

/** What Kator adds to a page that names it. The page is kept without it. */
function pageScripts(html: string): string[] {
  return [
    pageFontScript(html),
    sceneKitScript(html),
    sculptKitScript(html),
    inkKitScript(html),
  ].filter((script) => script !== null);
}

interface Encoder {
  /** Takes the next PNG, and waits while the encoder is busy. */
  write(png: Buffer): Promise<void>;
  /** Waits for the finished file. */
  finish(): Promise<void>;
  /** Ends it, whether or not it finished. */
  stop(): void;
}

/**
 * The pictures of a subject alone, worked out from three of each frame: the whole scene, the scene
 * without the subject, and the subject on nothing. What the subject adds to the scene is the
 * difference, so its glow, its shadow and the film look over it are kept, and put back over the same
 * background it gives the whole scene again. Colours go on a little past the edge, on grey, because
 * video stores colour for blocks of four pixels; without that a dark line would surround it. The three pictures of a frame are given one time.
 */
const CUT_OUT = [
  '[0:v]scale,format=gbrap,split=3[a][b][c]',
  "[a]select='eq(mod(n,3),0)',setpts=N,format=gbrp[film]",
  "[b]select='eq(mod(n,3),1)',setpts=N,format=gbrp,split[under][under2]",
  "[c]select='eq(mod(n,3),2)',setpts=N,alphaextract,format=gray,split[alpha][alpha2]",
  '[alpha2]format=gbrp[cover]',
  '[under2]lutrgb=r=0:g=0:b=0[black]',
  '[under][black][cover]maskedmerge[behind]',
  '[film][behind]blend=all_mode=subtract[added]',
  '[alpha]split[alpha1][alpha3]',
  '[added][alpha1]alphamerge,format=gbrap,split=3[sharp][soft][size]',
  '[sharp]unpremultiply=inplace=1[subject]',
  "[soft]gblur=sigma=3:steps=2,unpremultiply=inplace=1,lutrgb=a='min(maxval,val*12)'[edge]",
  '[size]lutrgb=r=128:g=128:b=128:a=maxval[grey]',
  '[grey][edge]overlay=format=gbrp[wide]',
  '[wide][subject]overlay=format=gbrp,format=gbrp[colour]',
  '[colour][alpha3]alphamerge',
].join(';');

/**
 * Writes PNG frames into a video with the same colours the exporter works in: H.264, or VP9 with
 * transparency for a `subject`, whose frames come as three pictures each (see `CUT_OUT`).
 */
function openEncoder(
  target: string,
  timebase: ProjectMetadata['defaultTimebase'],
  size: { readonly width: number; readonly height: number },
  subject = false,
): Encoder {
  const colour = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];
  const rate = `${String(timebase.rateNumerator)}/${String(timebase.rateDenominator)}`;
  const second = Math.max(1, Math.round(timebase.rateNumerator / timebase.rateDenominator));
  const scale = `scale=${String(size.width)}:${String(size.height)}:out_color_matrix=bt709:out_range=tv:flags=bicubic+accurate_rnd+full_chroma_int`;
  const child = spawn(
    resolveRuntimeTool('ffmpeg'),
    [
      // Chrome leaves the alpha channel out of an opaque picture. The `scale` in front of `CUT_OUT`
      // takes both kinds; by default FFmpeg would begin anew at each change.
      ...[
        '-v',
        'error',
        '-y',
        ...(subject ? ['-reinit_filter', '0'] : []),
        '-f',
        'image2pipe',
        '-framerate',
        rate,
        '-c:v',
        'png',
      ],
      ...['-i', 'pipe:0', '-an', '-map_metadata', '-1', '-fflags', '+bitexact'],
      ...(subject
        ? [
            '-filter_complex',
            `${CUT_OUT},${scale},format=yuva420p[out]`,
            ...['-map', '[out]', '-r', rate, '-flags:v', '+bitexact'],
            ...['-c:v', 'libvpx-vp9', '-crf', '16', '-b:v', '0', '-deadline', 'realtime'],
            // Alternate reference frames and transparency do not go together.
            ...['-cpu-used', '7', '-row-mt', '1', '-tile-columns', '2', '-auto-alt-ref', '0'],
            // A player decodes two pictures for each frame, so jumps need a near key frame.
            ...['-g', String(Math.max(1, Math.round(second / 2)))],
          ]
        : [
            ...['-vf', `${scale},format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium'],
            ...['-crf', '14', '-g', String(second), '-bf', '0'],
          ]),
      ...[...colour, '-color_range', 'tv'],
      ...(subject ? ['-f', 'webm'] : ['-movflags', '+faststart', '-f', 'mp4']),
      target,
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
  return {
    write: async (png) => {
      if (!input.write(png)) await Promise.race([once(input, 'drain'), done]);
    },
    finish: async () => {
      input.end();
      await done;
    },
    stop: () => {
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

interface MadeClip {
  /** The whole scene, or all of it but the subject when the page marks one. */
  readonly mediaId?: string;
  /** The subject alone, on nothing, for a track above. */
  readonly subjectMediaId?: string;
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

/**
 * How long the call that orders a clip waits: enough for a short clip and for most errors of a
 * page. The agent writes its next shot while a longer one is drawn.
 */
export const CLIP_FIRST_WAIT_MS = 4_000;

/**
 * How many clips are drawn at once. Each can need three browsers. On 12 threads two took 39 seconds
 * for what one after another took 69, and three were no faster.
 */
export function clipsAtOnce(threads = os.availableParallelism(), memory = os.totalmem()): number {
  return threads >= 8 && memory >= 14e9 ? 2 : 1;
}

/** Makes clips from pages, a few at a time. A page asked for twice is drawn once. */
export class GeneratedClipMaker {
  private readonly jobs: WaitingJobs<MadeClip>;

  constructor(
    private readonly models: LocalModelManager | undefined,
    waitMs?: number,
    private readonly onDiagnostic?: (event: DiagnosticEventInput) => void,
    private readonly firstWaitMs?: number,
  ) {
    this.jobs = new WaitingJobs(
      'Kator goes on drawing by itself. Do not wait now: preview and order the next shot, or do other work. Once every shot is ordered, call make_clip with only this jobId to get the mediaId and notes.',
      waitMs,
      clipsAtOnce(),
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
        JSON.stringify([
          ...[mediaDir, html, request.seconds, request.name, width, height, timebase],
          request.only ?? '',
        ]),
      )
      .digest('hex')
      .slice(0, 16);
    return this.jobs.run(
      jobId,
      (signal, progress) =>
        this.draw(
          { request, html, width, height, timebase, mediaDir, executable },
          signal,
          progress,
        ),
      input.signal,
      this.firstWaitMs,
    );
  }

  /** Renders only the requested `previewAt` timestamps as a fast JPEG contact sheet without saving a clip. */
  async preview(input: {
    readonly request: ClipRequest;
    readonly metadata: ProjectMetadata;
    readonly stage: { readonly width: number; readonly height: number };
    readonly signal?: AbortSignal | undefined;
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
          scripts: pageScripts(request.html),
        },
        async (page) => {
          for (let index = 0; index < previewAt.length; index += 1) {
            const seconds = previewAt[index]!;
            const png = await page.frame(seconds * 1000);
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
          : await stillShotNotes(work, previewAt, request, { width, height }, signal);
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
    },
    stopped: AbortSignal,
    progress: (fraction: number) => void,
  ): Promise<MadeClip> {
    const { request, width, height, timebase, mediaDir } = input;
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
      const scenePath = path.join(work, 'clip.mp4');
      const subjectPath = path.join(work, 'subject.webm');
      const pictures = new Set<string>();
      // One picture a second and the last one, to see afterwards whether anything happens.
      const looks = path.join(work, 'looks');
      fs.mkdirSync(looks);
      const lookTimes: number[] = [];
      const lookCount = Math.ceil(request.seconds) + 1;
      let notes: readonly string[] = [];
      let scene: Encoder | undefined;
      let subject: Encoder | undefined;
      // Each layer has a browser of its own, which goes through the same page in step: pictures
      // take most of the time, and one browser takes only one at once.
      const open = <T>(use: (page: ClipPage) => Promise<T>) =>
        withClipPage(
          {
            ...{ html: input.html, executable: input.executable, width, height, scale, signal },
            // Looked for in the page as it was written, not in the data of its pictures.
            scripts: pageScripts(request.html),
          },
          use,
        );
      const draw = async (
        film: ClipPage,
        layers?: { readonly under: ClipPage; readonly alone?: ClipPage },
      ) => {
        for (let index = 0; index < frames; index += 1) {
          const ms = (index * 1000 * timebase.rateDenominator) / timebase.rateNumerator;
          const layer = async (page: ClipPage | undefined, name: ClipLayer) => {
            if (!page) return undefined;
            const shot = await page.frame(ms);
            return index === 0 ? ((await page.show(name)) ?? shot) : shot;
          };
          const [whole, under, alone] = await Promise.all([
            // Its first frame was drawn to look for a subject.
            index === 0 ? first : layers?.alone || !layers ? film.frame(ms) : undefined,
            layer(layers?.under, 'background'),
            layer(layers?.alone, 'subject'),
          ]);
          const seen = whole ?? under!;
          if (pictures.size < 2) pictures.add(createHash('sha1').update(seen).digest('hex'));
          const due = Math.round((lookTimes.length * frames) / (lookCount - 1));
          if (index >= Math.min(due, frames - 1) && lookTimes.length < lookCount) {
            const name = `${String(lookTimes.length).padStart(2, '0')}.png`;
            await fs.promises.writeFile(path.join(looks, name), seen);
            lookTimes.push(ms / 1000);
          }
          await scene?.write(under ?? seen);
          if (subject && whole && under && alone) {
            for (const png of [whole, under, alone]) await subject.write(png);
          }
          progress((index + 1) / frames);
        }
        notes = film.messages();
      };
      let first: Buffer | undefined;
      try {
        await open(async (film) => {
          first = await film.frame(0);
          const layered = await film.hasSubject();
          if (request.only && !layered) {
            throw refuse(
              'This page marks no subject, so it has no layers. Mark it with data-layer="subject"',
            );
          }
          if (request.only !== 'subject') scene = openEncoder(scenePath, timebase, size);
          if (!layered) return draw(film);
          if (request.only === 'background') return open((under) => draw(film, { under }));
          subject = openEncoder(subjectPath, timebase, size, true);
          return open((under) => open((alone) => draw(film, { under, alone })));
        });
        await Promise.all([scene?.finish(), subject?.finish()]);
      } finally {
        scene?.stop();
        subject?.stop();
      }
      const keep = async (file: string, extension: string, name: string) => {
        const hash = await sha256FileAsync(file);
        const kept = clipFile(mediaDir, hash, extension);
        fs.writeFileSync(clipFile(mediaDir, hash, '.html'), request.html, { mode: 0o600 });
        fs.writeFileSync(clipFile(mediaDir, hash, '.txt'), name, { mode: 0o600 });
        if (!fs.existsSync(kept)) fs.renameSync(file, kept);
        return `made-${hash}`;
      };
      const layered = Boolean(subject) || Boolean(request.only);
      const label = (layer: string) =>
        layered ? clipName(`${request.name.slice(0, 66)} (${layer})`) : request.name;
      const made = {
        ...(scene ? { mediaId: await keep(scenePath, '.mp4', label('background')) } : {}),
        ...(subject ? { subjectMediaId: await keep(subjectPath, '.webm', label('subject')) } : {}),
      };
      const still =
        frames > 1 && pictures.size === 1
          ? ['Nothing moves: every frame is the same']
          : await stillShotNotes(looks, lookTimes, request, { width, height }, signal);
      this.onDiagnostic?.({
        type: 'local_ai.task.completed',
        taskKind: 'generated_clip',
        modelId: 'clip-browser',
        outcome: 'success',
        durationMs: Math.max(0, Math.round(performance.now() - startPerf)),
      });
      return {
        ...made,
        name: request.name,
        seconds: (frames * timebase.rateDenominator) / timebase.rateNumerator,
        sourceOutTicks: String(frames),
        ...size,
        ...(notes.length + still.length ? { notes: [...still, ...notes] } : {}),
      };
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
      await fs.promises
        .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
        .catch(() => undefined);
    }
  }
}
