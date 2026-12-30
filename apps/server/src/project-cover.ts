import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ProjectMetadata } from '@kator/contracts';
import {
  clipSpeed,
  computeCompositionDuration,
  flattenGroups,
  parseFilmComposition,
  rationalTimeToSeconds,
} from '@kator/core';
import { derivableMediaType } from './media-access.js';
import {
  buildCompositionRenderPlan,
  captureTemplateShots,
  renderComposition,
  type ExportTemplateSource,
} from './media-export.js';
import type { MediaFrameService } from './media-frames.js';
import { MediaProxyManager } from './media-proxy.js';
import { locateMedia, withLocatedMedia } from './project/locate-media.js';
import { resolveRuntimeTool } from './runtime-tools.js';
import { readTemplateShot } from './templates/template-clips.js';

const execFileAsync = promisify(execFile);
const COVER_MAX_SIDE = 480;
const COMPOSITION_COVER_TIMEOUT_MS = 15_000;

/** What the home screen shows for a recent project. */
export interface ProjectCover {
  /** A JPEG data URL in the project's shape, or null when it has no picture Kator can read. */
  readonly image: string | null;
}

/** The shape and length of a recent project, for the home screen. */
export interface ProjectDetails {
  readonly width: number;
  readonly height: number;
  readonly durationSeconds: number;
}

type AssetRecord = ProjectMetadata['assets'][number];

interface Candidate {
  readonly asset: AssetRecord;
  /** Time in the original, for a video. */
  readonly seconds: number;
}

/** Originals tried before giving up, so a project of missing media costs little. */
const MAX_TRIES = 3;

/**
 * Reads a project folder without opening the project: no lock, recovery or write. Throws when it
 * cannot be read.
 */
async function readProject(projectDir: string) {
  const read = (name: string) => fs.promises.readFile(path.join(projectDir, name), 'utf8');
  const [metadataRaw, html] = await Promise.all([read('project.json'), read('film.html')]);
  const metadata = withLocatedMedia(JSON.parse(metadataRaw) as ProjectMetadata, (locator) =>
    locateMedia(projectDir, locator),
  );
  return {
    metadata,
    html,
    assets: metadata.assets,
    film: parseFilmComposition(html, metadata.defaultTimebase),
  };
}

/** Null when the project cannot be read. */
export async function projectDetails(projectDir: string): Promise<ProjectDetails | null> {
  try {
    const { film } = await readProject(projectDir);
    return {
      width: film.width,
      height: film.height,
      durationSeconds: rationalTimeToSeconds(computeCompositionDuration(film)),
    };
  } catch {
    return null;
  }
}

/**
 * The first picture on the timeline, else the first imported one. Null when the project cannot be
 * read.
 */
export async function projectCover(
  projectDir: string,
  frames: MediaFrameService,
): Promise<ProjectCover | null> {
  let loaded: Awaited<ReturnType<typeof readProject>>;
  let candidates: Candidate[];
  let aspect: number;
  try {
    loaded = await readProject(projectDir);
    aspect = loaded.film.width / loaded.film.height;
    candidates = coverCandidates(loaded.film, loaded.assets);
  } catch {
    return null;
  }
  for (const { asset, seconds } of candidates.slice(0, MAX_TRIES)) {
    try {
      const jpeg = await frames.get(asset, { kind: 'cover', seconds, aspect });
      return { image: `data:image/jpeg;base64,${jpeg.toString('base64')}` };
    } catch {
      // Missing or unreadable original; the next one may still work.
    }
  }
  const rendered = await renderTemplateCover(projectDir, loaded);
  return { image: rendered };
}

/** Fallback cover for projects built from titles, shapes, or groups without video/image footage. */
async function renderTemplateCover(
  projectDir: string,
  loaded: Awaited<ReturnType<typeof readProject>>,
): Promise<string | null> {
  const { film, html, metadata } = loaded;
  const visibleTemplates = flattenGroups(film)
    .tracks.filter(({ attrs }) => attrs['hidden'] !== true && attrs['hidden'] !== 'true')
    .flatMap(({ clips }) => clips)
    .filter(({ tag, disabled }) => !disabled && tag === 'iframe');
  if (visibleTemplates.length === 0) return null;

  const duration = rationalTimeToSeconds(computeCompositionDuration(film));
  if (!(duration > 0)) return null;
  const fps = metadata.defaultTimebase.rateNumerator / metadata.defaultTimebase.rateDenominator;
  const frameCount = Math.max(1, Math.round(duration * fps));
  const firstAt = Math.min(...visibleTemplates.map((clip) => rationalTimeToSeconds(clip.at)));
  const sampleSec = Math.min(duration - 1 / fps, firstAt + Math.min(0.8, duration / 4));
  const frame = Math.max(0, Math.min(frameCount - 1, Math.floor(sampleSec * fps + 1e-6)));

  const scale = Math.min(1, COVER_MAX_SIDE / Math.max(film.width, film.height));
  const even = (size: number) => Math.max(2, Math.floor((size * scale) / 2) * 2);
  const still = { width: even(film.width), height: even(film.height) };

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-cover-'));
  const proxy = new MediaProxyManager({ cacheDir: path.join(work, 'cache') });
  const leases: (() => void)[] = [];
  const timeout = AbortSignal.timeout(COMPOSITION_COVER_TIMEOUT_MS);
  try {
    const templates: ExportTemplateSource = {
      shots: captureTemplateShots(html, metadata, (clip) => readTemplateShot(projectDir, clip)),
      ensureRaster: async (raster) => {
        const drawn = await proxy.ensureTemplateRaster(raster);
        leases.push(proxy.acquireLease(drawn.imagePath));
        return drawn;
      },
      ensureEntrance: async (title) => {
        const drawn = await proxy.ensureTitleEntrance(title);
        if (drawn) leases.push(proxy.acquireLease(drawn.moviePath));
        return drawn;
      },
    };
    const plan = await buildCompositionRenderPlan(html, metadata, {
      signal: timeout,
      templates,
      pictureOnly: true,
      range: { startSec: frame / fps, endSec: (frame + 1) / fps },
    });
    const pngPath = path.join(work, 'cover.png');
    await renderComposition(
      plan,
      pngPath,
      { threads: 2, still },
      { signal: timeout, onProgress: () => undefined },
    );
    const { stdout } = await execFileAsync(
      resolveRuntimeTool('ffmpeg'),
      ['-v', 'error', '-i', pngPath, '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, signal: timeout, windowsHide: true },
    );
    return stdout.length > 0 ? `data:image/jpeg;base64,${stdout.toString('base64')}` : null;
  } catch {
    return null;
  } finally {
    for (const release of leases) release();
    await fs.promises
      .rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      .catch(() => undefined);
  }
}

function coverCandidates(
  film: ReturnType<typeof parseFilmComposition>,
  assets: readonly AssetRecord[],
): Candidate[] {
  const isPicture = (asset: AssetRecord) =>
    /^(video|image)\//.test(derivableMediaType(asset) ?? '');
  const placed = flattenGroups(film)
    .tracks.filter(({ attrs }) => attrs['hidden'] !== true && attrs['hidden'] !== 'true')
    .flatMap(({ clips }) => clips)
    .filter(({ tag, disabled }) => !disabled && (tag === 'video' || tag === 'img'))
    .map((clip) => ({ clip, at: rationalTimeToSeconds(clip.at) }))
    // Stable: of clips that start together, the lowest wins, which is footage rather than a logo.
    .sort((a, b) => a.at - b.at)
    .flatMap(({ clip }): Candidate[] => {
      const asset =
        assets.find((item) => item.aliasPath === clip.sourcePath) ??
        assets.find((item) => item.locator === clip.sourcePath);
      if (!asset || !isPicture(asset)) return [];
      if (clip.tag === 'img') return [{ asset, seconds: 0 }];
      const start = rationalTimeToSeconds(clip.sourceIn);
      const length = rationalTimeToSeconds(clip.sourceOut) - start;
      // Half a second in, as in the media panel: many clips start on black.
      const seconds = start + Math.min(0.5 * clipSpeed(clip), length / 2);
      return [{ asset, seconds }];
    });
  if (placed.length) return placed;
  return assets.filter(isPicture).map((asset) => ({
    asset,
    seconds: Math.min(0.5, rationalTimeToSeconds(asset.duration) / 2),
  }));
}
