import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import {
  clipSpeed,
  computeCompositionDuration,
  flattenGroups,
  parseFilmComposition,
  rationalTimeToSeconds,
} from '@kator/core';
import { derivableMediaType } from './media-access.js';
import type { MediaFrameService } from './media-frames.js';
import { locateMedia, withLocatedMedia } from './project/locate-media.js';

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
  const [metadata, html] = await Promise.all([read('project.json'), read('film.html')]);
  const { assets, defaultTimebase } = withLocatedMedia(
    JSON.parse(metadata) as ProjectMetadata,
    (locator) => locateMedia(projectDir, locator),
  );
  return { assets, film: parseFilmComposition(html, defaultTimebase) };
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
  let candidates: Candidate[];
  let aspect: number;
  try {
    const { assets, film } = await readProject(projectDir);
    aspect = film.width / film.height;
    candidates = coverCandidates(film, assets);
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
  return { image: null };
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
