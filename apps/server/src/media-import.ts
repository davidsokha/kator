import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ProjectMetadata } from '@kator/contracts';
import { createRationalTime, SUPPORTED_MEDIA, toStageSide } from '@kator/core';
import { initialAudioSelection } from './audio-selection.js';
import { layoutDevTimeline, type DevTimelineSource } from './dev-timeline.js';
import { resolveRuntimeTool, SELF_CONTAINED_FORMATS } from './runtime-tools.js';
import { drawSvgPicture } from './svg-picture.js';
import { probeStreamInventory, probeStreamInventorySync } from './stream-inventory.js';

export type MediaKind = 'video' | 'audio' | 'image';
export type AssetRecord = ProjectMetadata['assets'][number];

// Default length for a still image placed on the timeline. This is an editing default, not a
// property of the file.
export const STILL_IMAGE_SECONDS = 3;

export interface ProbedMedia {
  readonly duration: AssetRecord['duration'];
  readonly codec: string;
  readonly width: number;
  readonly height: number;
  /** Videos only: whether the file has an audio stream. */
  readonly hasAudio?: boolean;
  readonly transparent?: true;
  /** `matroska` when a `.mkv` file's container was confirmed. */
  readonly container?: 'matroska';
}

/** Registration fields a Matroska original carries beyond a plain asset (ADR-M1-02). */
type MatroskaFields = Pick<AssetRecord, 'container' | 'selectedAudioStream'>;

/**
 * The container and the audio stream recorded at import: a lone audio stream or the single
 * `default`-flagged one. With several and no clear default nothing is chosen for the person, and
 * the asset reports "choice required" until they pick one.
 */
function matroskaFields(inventory: Parameters<typeof initialAudioSelection>[0]): MatroskaFields {
  const selected = initialAudioSelection(inventory);
  return { container: 'matroska', ...(selected ? { selectedAudioStream: selected } : {}) };
}

export function formatClipLabel(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
}

/** Hashes the file's contents in chunks, so large originals are not read into memory at once. */
export function sha256FileContents(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function parseRate(value: unknown): { numerator: number; denominator: number } | null {
  const match = typeof value === 'string' ? /^(\d+)\/(\d+)$/.exec(value) : null;
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  return numerator > 0 && denominator > 0 ? { numerator, denominator } : null;
}

/**
 * Reads duration, dimensions and codec with ffprobe. Returns null when the file cannot be probed,
 * so the caller skips it instead of inventing metadata.
 */
/**
 * Rotation in degrees that players apply when showing a stream. Phones often store a vertical
 * video as a landscape frame plus this flag; the displayed size swaps width and height.
 */
export function streamRotation(stream: Record<string, unknown>): number {
  const sideData = stream['side_data_list'];
  if (Array.isArray(sideData)) {
    for (const entry of sideData) {
      if (entry && typeof entry === 'object' && 'rotation' in entry) {
        const value = Number((entry as Record<string, unknown>)['rotation']);
        if (Number.isFinite(value)) return value;
      }
    }
  }
  const tags = stream['tags'];
  if (tags && typeof tags === 'object' && 'rotate' in tags) {
    const value = Number((tags as Record<string, unknown>)['rotate']);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

/** WebM keeps the transparency of VP8 and VP9 beside the picture and says so only in a tag. */
function streamIsTransparent(stream: Record<string, unknown>): boolean {
  if (stream['codec_name'] !== 'vp9' && stream['codec_name'] !== 'vp8') return false;
  const tags = (stream['tags'] ?? {}) as Record<string, unknown>;
  return Object.entries(tags).some(
    ([key, value]) => key.toLowerCase() === 'alpha_mode' && String(value) === '1',
  );
}

export function probeMedia(filePath: string, kind: MediaKind): ProbedMedia | null {
  let report: {
    format?: { duration?: string; format_name?: string };
    streams?: Array<Record<string, unknown>>;
  };
  try {
    report = JSON.parse(
      execFileSync(
        resolveRuntimeTool('ffprobe'),
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-format_whitelist',
          SELF_CONTAINED_FORMATS,
          '-show_format',
          '-show_streams',
          '-of',
          'json',
          filePath,
        ],
        { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] },
      ),
    ) as typeof report;
  } catch {
    return null;
  }
  // A `.mkv` name is not proof: the container ffprobe reads must be Matroska.
  const matroska =
    path.extname(filePath).toLowerCase() === '.mkv'
      ? /(^|,)matroska(,|$)/.test(report.format?.format_name ?? '')
      : false;
  if (path.extname(filePath).toLowerCase() === '.mkv' && !matroska) return null;
  const streams = report.streams ?? [];
  const visual = streams.find((stream) => stream['codec_type'] === 'video');
  const audio = streams.find((stream) => stream['codec_type'] === 'audio');
  const primary = kind === 'audio' ? audio : visual;
  if (!primary || typeof primary['codec_name'] !== 'string') return null;
  const codedWidth = kind === 'audio' ? 0 : Number(primary['width']);
  const codedHeight = kind === 'audio' ? 0 : Number(primary['height']);
  if (kind !== 'audio' && !(codedWidth > 0 && codedHeight > 0)) return null;
  const quarterTurned = Math.abs(streamRotation(primary)) % 180 === 90;
  const width = quarterTurned ? codedHeight : codedWidth;
  const height = quarterTurned ? codedWidth : codedHeight;

  if (kind === 'image') {
    return {
      duration: createRationalTime(String(STILL_IMAGE_SECONDS), 1, 1),
      codec: primary['codec_name'],
      width,
      height,
    };
  }
  const seconds = Number(report.format?.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  // Video durations are whole frames at the stream's own rate; audio is whole milliseconds.
  // Both round down so a clip never claims more than the source holds.
  const rate =
    kind === 'video'
      ? (parseRate(primary['avg_frame_rate']) ?? parseRate(primary['r_frame_rate']))
      : { numerator: 1000, denominator: 1 };
  if (!rate) return null;
  const transparent = kind === 'video' && streamIsTransparent(primary);
  // WebM counts in whole milliseconds, so the time and length of the last frame can together read one short.
  // ffprobe prints microseconds, so a whole frame count can land a hair under: 103 frames read 102.99999.
  const ticks = Math.floor(
    ((seconds + (transparent ? 0.001 : 0)) * rate.numerator) / rate.denominator + 0.001,
  );
  if (ticks <= 0) return null;
  return {
    duration: createRationalTime(String(ticks), rate.numerator, rate.denominator),
    codec: primary['codec_name'],
    width,
    height,
    ...(kind === 'video' ? { hasAudio: audio !== undefined } : {}),
    ...(transparent ? { transparent: true as const } : {}),
    ...(matroska ? { container: 'matroska' as const } : {}),
  };
}

export interface ImportedAsset {
  readonly kind: MediaKind;
  /** Drawn from an SVG, so its size in pixels says nothing about the project. */
  readonly drawn?: boolean;
  readonly record: AssetRecord;
}

export interface MediaFolderScan {
  readonly assets: readonly ImportedAsset[];
  /** Supported files that ffprobe could not read. No metadata is invented for them. */
  readonly skipped: number;
}

/**
 * Registers every supported regular file directly inside `mediaDir`, in name order. Originals are
 * linked in place (never copied or modified); each gets a content hash and probed metadata.
 * Symbolic links and subfolders are not followed. An SVG is drawn into `madeMediaDir`, and skipped
 * without one.
 */
export function scanMediaFolder(mediaDir: string, madeMediaDir?: string): MediaFolderScan {
  const resolvedDir = fs.realpathSync(path.resolve(mediaDir));
  const entries = fs
    .readdirSync(resolvedDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name));

  const assets: ImportedAsset[] = [];
  let skipped = 0;
  // `logo.svg` becomes `logo.png`, which may lie beside it.
  const listed = new Set(entries.map((entry) => entry.name.toLowerCase()));
  const drawnName = (name: string) => {
    const stem = path.parse(name).name;
    let free = `${stem}.png`;
    for (let n = 2; listed.has(free.toLowerCase()); n += 1) free = `${stem} (${String(n)}).png`;
    listed.add(free.toLowerCase());
    return free;
  };
  for (const entry of entries) {
    const extension = path.extname(entry.name).toLowerCase();
    if (!Object.hasOwn(SUPPORTED_MEDIA, extension)) continue;
    const mediaInfo = SUPPORTED_MEDIA[extension as keyof typeof SUPPORTED_MEDIA];
    let filePath = path.join(resolvedDir, entry.name);
    let { name } = entry;
    const drawn = extension === '.svg';
    if (drawn) {
      const picture = madeMediaDir ? drawSvgPicture(filePath, madeMediaDir) : null;
      if (!picture || 'refused' in picture) {
        skipped += 1;
        continue;
      }
      filePath = picture.file;
      name = drawnName(name);
    }
    const probed = probeMedia(filePath, mediaInfo.kind);
    if (!probed) {
      skipped += 1;
      continue;
    }
    const sha256 = sha256FileContents(filePath);
    let matroska: MatroskaFields = {};
    if (probed.container === 'matroska') {
      try {
        matroska = matroskaFields(probeStreamInventorySync(filePath, sha256));
      } catch {
        skipped += 1;
        continue;
      }
    }
    assets.push({
      kind: mediaInfo.kind,
      ...(drawn ? { drawn } : {}),
      record: {
        assetId: `asset-${String(assets.length + 1).padStart(2, '0')}`,
        aliasPath: `assets/originals/${name}`,
        locator: filePath,
        sha256,
        duration: probed.duration,
        codec: probed.codec,
        width: probed.width,
        height: probed.height,
        readOnly: true,
        ...(probed.hasAudio === undefined ? {} : { hasAudio: probed.hasAudio }),
        ...(probed.transparent ? { transparent: true as const } : {}),
        ...matroska,
      },
    });
  }
  return { assets, skipped };
}

/** A file chosen for import, probed and hashed but not yet given an ID in a project. */
export interface ProbedFile {
  readonly name: string;
  readonly kind: MediaKind;
  readonly record: Omit<AssetRecord, 'assetId' | 'aliasPath'>;
}

export async function sha256FileAsync(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

/**
 * Probes and hashes one chosen file. Returns null when its type is unsupported or ffprobe cannot
 * read it. Hashing yields between chunks, so the editor keeps working during a large import. An SVG
 * is drawn first, with `drawSvgPicture`, and its picture is probed.
 */
export async function probeFileForImport(filePath: string): Promise<ProbedFile | null> {
  const extension = path.extname(filePath).toLowerCase();
  if (!Object.hasOwn(SUPPORTED_MEDIA, extension) || extension === '.svg') return null;
  const { kind } = SUPPORTED_MEDIA[extension as keyof typeof SUPPORTED_MEDIA];
  if (!fs.statSync(filePath).isFile()) return null;
  const probed = probeMedia(filePath, kind);
  if (!probed) return null;
  const sha256 = await sha256FileAsync(filePath);
  let matroska: MatroskaFields = {};
  if (probed.container === 'matroska') {
    try {
      matroska = matroskaFields(await probeStreamInventory(filePath, sha256));
    } catch {
      return null;
    }
  }
  return {
    name: path.basename(filePath),
    kind,
    record: {
      locator: filePath,
      sha256,
      duration: probed.duration,
      codec: probed.codec,
      width: probed.width,
      height: probed.height,
      readOnly: true,
      ...(probed.hasAudio === undefined ? {} : { hasAudio: probed.hasAudio }),
      ...(probed.transparent ? { transparent: true as const } : {}),
      ...matroska,
    },
  };
}

const STANDARD_RATES = [
  [24000, 1001],
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [50, 1],
  [60000, 1001],
  [60, 1],
] as const;

/**
 * Frame rate an empty project takes from its first video. A measured average (as variable-rate
 * files report) snaps to the standard rate it is within 0.1 % of; anything else is left alone.
 */
export function projectRateFor(
  files: readonly ProbedFile[],
): ProjectMetadata['defaultTimebase'] | undefined {
  const duration = files.find((file) => file.kind === 'video')?.record.duration;
  if (!duration) return undefined;
  const fps = duration.rateNumerator / duration.rateDenominator;
  const standard = STANDARD_RATES.map(([n, d]) => ({ n, d, off: Math.abs(n / d / fps - 1) })).sort(
    (a, b) => a.off - b.off,
  )[0]!;
  return standard.off < 0.001
    ? { rateNumerator: standard.n, rateDenominator: standard.d }
    : undefined;
}

/** Stage size when no video or still sets one. */
const DEFAULT_STAGE = { width: 1920, height: 1080 } as const;

/**
 * The project's starting stage ("Original"): the displayed size of the first video, or of the
 * first still when there is no video, rounded to even pixels. Falls back to 1920×1080.
 */
export function initialStageFor(assets: readonly ImportedAsset[]): {
  width: number;
  height: number;
} {
  const source =
    assets.find((asset) => asset.kind === 'video') ??
    assets.find((asset) => asset.kind === 'image' && !asset.drawn);
  if (!source || !(source.record.width > 0 && source.record.height > 0)) return DEFAULT_STAGE;
  return { width: toStageSide(source.record.width), height: toStageSide(source.record.height) };
}

/** Fallback project rate when no video sets one (stills and audio only). */
const DEFAULT_TIMEBASE = { rateNumerator: 30, rateDenominator: 1 } as const;

/**
 * Builds the first revision of a project: the project takes the frame rate of its first video,
 * and every video and still is placed end to end on track v1 in import order. Audio is
 * registered as an asset but not placed yet.
 */
export function buildInitialProject(input: {
  readonly projectId: string;
  readonly name: string;
  readonly stage?: { width: number; height: number };
  readonly assets: readonly ImportedAsset[];
}): { metadata: ProjectMetadata; filmHtml: string } {
  const firstVideo = input.assets.find((asset) => asset.kind === 'video');
  const timebase = firstVideo
    ? {
        rateNumerator: firstVideo.record.duration.rateNumerator,
        rateDenominator: firstVideo.record.duration.rateDenominator,
      }
    : DEFAULT_TIMEBASE;

  const placed = input.assets.filter((asset) => asset.kind !== 'audio');
  const sources: DevTimelineSource[] = placed.map((asset, index) => ({
    tag: asset.kind === 'image' ? 'img' : 'video',
    id: `clip-${String(index + 1).padStart(2, '0')}`,
    label: formatClipLabel(path.posix.basename(asset.record.aliasPath)),
    aliasPath: asset.record.aliasPath,
    duration: asset.record.duration,
  }));
  const clips = layoutDevTimeline(sources, timebase);
  const stage = input.stage ?? initialStageFor(input.assets);

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId: input.projectId,
    name: input.name,
    defaultTimebase: timebase,
    activeRevision: 'rev-0001',
    locks: [],
    assets: input.assets.map((asset) => asset.record),
  };
  const filmHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${String(stage.width)}, height=${String(stage.height)}">
</head>
<body>
<section id="v1">
${clips.join('\n')}
</section>
<section id="a1">
</section>
</body>
</html>
`;
  return { metadata, filmHtml };
}

export interface OriginalsReport {
  readonly available: number;
  readonly missing: number;
  readonly changed: number;
}

/**
 * Checks each registered original against its recorded hash without modifying anything. Missing
 * or changed media stays registered; the editor shows it as unavailable until it is relinked.
 */
export function checkOriginals(assets: readonly AssetRecord[]): OriginalsReport {
  let available = 0;
  let missing = 0;
  let changed = 0;
  for (const asset of assets) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(asset.locator);
    } catch {
      missing += 1;
      continue;
    }
    if (!stat.isFile()) {
      missing += 1;
    } else if (sha256FileContents(asset.locator) !== asset.sha256) {
      changed += 1;
    } else {
      available += 1;
    }
  }
  return { available, missing, changed };
}
