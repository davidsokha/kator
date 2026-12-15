import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  STREAM_DISPOSITION_FLAGS,
  STREAM_INVENTORY_SCHEMA_VERSION,
  type AudioStreamDetails,
  type ProjectMetadata,
  type RationalTime,
  type StreamCodecType,
  type StreamDispositionFlag,
  type StreamEntry,
  type StreamFrameRate,
  type StreamInventory,
  type SubtitleStreamDetails,
  type VideoStreamDetails,
} from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import { derivableMediaType, type MediaGrantSigner } from './media-access.js';
import { streamRotation } from './media-import.js';
import { buildDerivedCacheKey } from './media-proxy.js';
import { resolveRuntimeTool } from './runtime-tools.js';

/**
 * Stream inventory (ADR-M1-01, M1-B): every relevant stream of a registered original, from one
 * bounded ffprobe call. The record is derived analysis keyed by the asset's SHA-256 and the schema
 * version. It does not replace `MediaAssetRecord` and is not composition timing.
 *
 * Everything ffprobe reports is untrusted input. Strings are limited to plain tokens, counts and
 * sizes are bounded, and anything missing or unusable becomes `null`, never zero. Stream titles
 * and other free-text tags are not read at all.
 */

/** Streams recorded per file. A file declaring more is reported as `truncated`. */
export const MAX_INVENTORY_STREAMS = 128;
/** ffprobe output limit. Output beyond it is refused, not cut, because JSON cannot be cut safely. */
export const MAX_PROBE_OUTPUT_BYTES = 2 * 1024 * 1024;
export const PROBE_TIMEOUT_MS = 20_000;

const MAX_TOKEN_CHARS = 64;
const MAX_LANGUAGE_CHARS = 32;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_.,()+:-]+$/;
const LANGUAGE_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Subtitle codecs FFmpeg can write as SRT or WebVTT text. */
const TEXT_SUBTITLE_CODECS: ReadonlySet<string> = new Set([
  'subrip',
  'srt',
  'ass',
  'ssa',
  'webvtt',
  'mov_text',
  'text',
  'subviewer',
  'subviewer1',
  'microdvd',
  'jacosub',
  'mpl2',
  'realtext',
  'sami',
  'stl',
  'vplayer',
]);
/** Subtitle codecs that carry pictures of text. */
const BITMAP_SUBTITLE_CODECS: ReadonlySet<string> = new Set([
  'hdmv_pgs_subtitle',
  'dvd_subtitle',
  'dvb_subtitle',
  'xsub',
]);

/** Only these ffprobe fields are requested, which also keeps titles and other tags out. */
const PROBE_ENTRIES = [
  'format=format_name,start_time,duration',
  'stream=index,codec_type,codec_name,width,height,coded_width,coded_height,field_order,' +
    'r_frame_rate,avg_frame_rate,time_base,start_pts,duration_ts,sample_rate,channels,' +
    'channel_layout,sample_fmt,bits_per_sample',
  'stream_tags=language,rotate',
  'stream_disposition',
  'stream_side_data=rotation',
].join(':');

// ---------------------------------------------------------------------------------------------
// Parsing

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function token(value: unknown, maxChars = MAX_TOKEN_CHARS): string | null {
  return typeof value === 'string' && value.length <= maxChars && TOKEN_PATTERN.test(value)
    ? value
    : null;
}

function wholeNumber(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d{1,12}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function parseFraction(value: unknown): { numerator: number; denominator: number } | null {
  const match = typeof value === 'string' ? /^(\d{1,12})\/(\d{1,12})$/.exec(value) : null;
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  return numerator > 0 && denominator > 0 ? { numerator, denominator } : null;
}

function parseFrameRate(value: unknown): StreamFrameRate | null {
  return parseFraction(value);
}

function safeTime(
  ticks: string,
  rateNumerator: number,
  rateDenominator: number,
): RationalTime | null {
  try {
    return createRationalTime(ticks, rateNumerator, rateDenominator);
  } catch {
    return null;
  }
}

/** A stream timestamp: integer ticks of the stream's own time base, kept exact. */
function streamTime(
  ticks: unknown,
  timeBase: { numerator: number; denominator: number } | null,
): RationalTime | null {
  if (!timeBase) return null;
  const text =
    typeof ticks === 'number' && Number.isSafeInteger(ticks)
      ? String(ticks)
      : typeof ticks === 'string' && /^-?\d{1,15}$/.test(ticks)
        ? ticks
        : null;
  // One tick lasts `numerator/denominator` seconds, so the rate is the inverse fraction.
  return text === null ? null : safeTime(text, timeBase.denominator, timeBase.numerator);
}

/**
 * Container times arrive as decimal seconds ("0.023000"). The digits are converted exactly to
 * ticks of a power-of-ten rate; no floating-point value is involved.
 */
function decimalSecondsTime(value: unknown): RationalTime | null {
  const match = typeof value === 'string' ? /^(-?)(\d{1,12})(?:\.(\d{1,9}))?$/.exec(value) : null;
  if (!match) return null;
  const fraction = match[3] ?? '';
  const digits = `${match[2] ?? '0'}${fraction}`.replace(/^0+(?=\d)/, '');
  const ticks = digits === '0' ? '0' : `${match[1] ?? ''}${digits}`;
  return safeTime(ticks, 10 ** fraction.length, 1);
}

function dispositionsOf(value: unknown): readonly StreamDispositionFlag[] {
  const record = asRecord(value);
  if (!record) return [];
  return STREAM_DISPOSITION_FLAGS.filter((flag) => record[flag] === 1);
}

function codecTypeOf(value: unknown): StreamCodecType {
  switch (value) {
    case 'video':
    case 'audio':
    case 'subtitle':
    case 'data':
    case 'attachment':
      return value;
    default:
      return 'other';
  }
}

function videoDetails(stream: Record<string, unknown>): VideoStreamDetails {
  const codedWidth = wholeNumber(stream['width']);
  const codedHeight = wholeNumber(stream['height']);
  const rotation = streamRotation(stream);
  const quarterTurn = Math.abs(rotation) % 180 === 90;
  return {
    codedWidth,
    codedHeight,
    displayWidth: quarterTurn ? codedHeight : codedWidth,
    displayHeight: quarterTurn ? codedWidth : codedHeight,
    rotation,
    averageFrameRate: parseFrameRate(stream['avg_frame_rate']),
    realFrameRate: parseFrameRate(stream['r_frame_rate']),
    fieldOrder: token(stream['field_order'], 24),
  };
}

function audioDetails(stream: Record<string, unknown>): AudioStreamDetails {
  return {
    sampleRate: wholeNumber(stream['sample_rate']),
    channels: wholeNumber(stream['channels']),
    channelLayout: token(stream['channel_layout']),
    sampleFormat: token(stream['sample_fmt'], 16),
    bitsPerSample: wholeNumber(stream['bits_per_sample']),
  };
}

function subtitleDetails(codecName: string | null): SubtitleStreamDetails {
  if (codecName !== null && TEXT_SUBTITLE_CODECS.has(codecName)) {
    return { class: 'textual', supported: true };
  }
  if (codecName !== null && BITMAP_SUBTITLE_CODECS.has(codecName)) {
    return { class: 'bitmap', supported: false };
  }
  return { class: 'unknown', supported: false };
}

function streamEntry(raw: Record<string, unknown>, position: number): StreamEntry {
  const codecType = codecTypeOf(raw['codec_type']);
  const codecName = token(raw['codec_name']);
  const timeBase = parseFraction(raw['time_base']);
  const tags = asRecord(raw['tags']);
  const language =
    typeof tags?.['language'] === 'string' &&
    tags['language'].length <= MAX_LANGUAGE_CHARS &&
    LANGUAGE_PATTERN.test(tags['language'])
      ? tags['language']
      : null;
  const index =
    typeof raw['index'] === 'number' && Number.isSafeInteger(raw['index']) && raw['index'] >= 0
      ? raw['index']
      : position;
  return {
    index,
    codecType,
    codecName,
    language,
    dispositions: dispositionsOf(raw['disposition']),
    timeBase,
    start: streamTime(raw['start_pts'], timeBase),
    duration: streamTime(raw['duration_ts'], timeBase),
    video: codecType === 'video' ? videoDetails(raw) : null,
    audio: codecType === 'audio' ? audioDetails(raw) : null,
    subtitle: codecType === 'subtitle' ? subtitleDetails(codecName) : null,
  };
}

/** Builds an inventory from parsed ffprobe JSON. Unreadable entries become nulls, not guesses. */
export function parseStreamInventory(
  report: unknown,
  context: { readonly assetSha256: string; readonly sourceSizeBytes: number },
): StreamInventory {
  const root = asRecord(report);
  const format = asRecord(root?.['format']);
  const rawStreams = Array.isArray(root?.['streams']) ? (root['streams'] as unknown[]) : [];
  const streams: StreamEntry[] = [];
  rawStreams.slice(0, MAX_INVENTORY_STREAMS).forEach((raw, position) => {
    const record = asRecord(raw);
    if (record) streams.push(streamEntry(record, position));
  });
  return {
    schemaVersion: STREAM_INVENTORY_SCHEMA_VERSION,
    assetSha256: context.assetSha256,
    container: {
      formatName: token(format?.['format_name'], 128),
      start: decimalSecondsTime(format?.['start_time']),
      duration: decimalSecondsTime(format?.['duration']),
    },
    streams,
    totalStreams: rawStreams.length,
    truncated: rawStreams.length > MAX_INVENTORY_STREAMS,
    sourceSizeBytes: context.sourceSizeBytes,
  };
}

// ---------------------------------------------------------------------------------------------
// Probing

export type StreamInventoryErrorCode =
  | 'FILE_UNAVAILABLE'
  | 'PROBE_FAILED'
  | 'PROBE_TIMEOUT'
  | 'PROBE_OUTPUT_TOO_LARGE'
  | 'PROBE_UNREADABLE';

export class StreamInventoryError extends Error {
  readonly code: StreamInventoryErrorCode;

  constructor(code: StreamInventoryErrorCode) {
    // The message is the closed code: ffprobe's own text can contain paths and is never kept.
    super(code);
    this.name = 'StreamInventoryError';
    this.code = code;
  }
}

export interface ProbeOptions {
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
}

/**
 * Runs one bounded ffprobe over `filePath` and returns its inventory. `assetSha256` is the
 * fingerprint registered for the file; it is recorded, not re-verified here.
 */
export async function probeStreamInventory(
  filePath: string,
  assetSha256: string,
  options: ProbeOptions = {},
): Promise<StreamInventory> {
  let sizeBytes: number;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a regular file');
    sizeBytes = stat.size;
  } catch {
    throw new StreamInventoryError('FILE_UNAVAILABLE');
  }
  // An absolute path cannot be read as an option, and only the file protocol may be opened.
  const target = path.resolve(filePath);
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      resolveRuntimeTool('ffprobe'),
      [
        '-v',
        'error',
        '-hide_banner',
        '-protocol_whitelist',
        'file',
        '-show_entries',
        PROBE_ENTRIES,
        '-of',
        'json',
        '-i',
        target,
      ],
      {
        encoding: 'utf8',
        timeout: options.timeoutMs ?? PROBE_TIMEOUT_MS,
        maxBuffer: options.maxOutputBytes ?? MAX_PROBE_OUTPUT_BYTES,
        signal: options.signal,
        windowsHide: true,
      },
      (error, out) => {
        if (!error) {
          resolve(out);
          return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          reject(new StreamInventoryError('PROBE_OUTPUT_TOO_LARGE'));
        } else if ((error as { killed?: boolean }).killed || code === 'ABORT_ERR') {
          reject(new StreamInventoryError('PROBE_TIMEOUT'));
        } else {
          reject(new StreamInventoryError('PROBE_FAILED'));
        }
      },
    );
  });
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new StreamInventoryError('PROBE_UNREADABLE');
  }
  return parseStreamInventory(report, { assetSha256, sourceSizeBytes: sizeBytes });
}

/**
 * Same bounded probe for the synchronous folder scan used when a project is created from a media
 * folder. It blocks, so the import and editor paths use `probeStreamInventory` instead.
 */
export function probeStreamInventorySync(
  filePath: string,
  assetSha256: string,
  options: Omit<ProbeOptions, 'signal'> = {},
): StreamInventory {
  let sizeBytes: number;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a regular file');
    sizeBytes = stat.size;
  } catch {
    throw new StreamInventoryError('FILE_UNAVAILABLE');
  }
  let stdout: string;
  try {
    stdout = execFileSync(
      resolveRuntimeTool('ffprobe'),
      [
        '-v',
        'error',
        '-hide_banner',
        '-protocol_whitelist',
        'file',
        '-show_entries',
        PROBE_ENTRIES,
        '-of',
        'json',
        '-i',
        path.resolve(filePath),
      ],
      {
        encoding: 'utf8',
        timeout: options.timeoutMs ?? PROBE_TIMEOUT_MS,
        maxBuffer: options.maxOutputBytes ?? MAX_PROBE_OUTPUT_BYTES,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      },
    );
  } catch {
    throw new StreamInventoryError('PROBE_FAILED');
  }
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new StreamInventoryError('PROBE_UNREADABLE');
  }
  return parseStreamInventory(report, { assetSha256, sourceSizeBytes: sizeBytes });
}

// ---------------------------------------------------------------------------------------------
// Stream selection

export type StreamSelection =
  | { readonly kind: 'selected'; readonly stream: StreamEntry }
  | { readonly kind: 'none' }
  | { readonly kind: 'choice-required'; readonly candidates: readonly StreamEntry[] }
  | { readonly kind: 'not-found' };

/**
 * Picks the audio or subtitle stream a later step should use. An explicit `requestedIndex` must
 * name a stream of that type. Otherwise a lone stream is chosen, or the only stream flagged
 * `default`; any other situation asks for a choice. Language is never used to guess.
 */
export function selectStream(
  inventory: StreamInventory,
  codecType: 'audio' | 'subtitle',
  requestedIndex?: number,
): StreamSelection {
  const candidates = inventory.streams.filter((stream) => stream.codecType === codecType);
  if (requestedIndex !== undefined) {
    const stream = candidates.find((item) => item.index === requestedIndex);
    return stream ? { kind: 'selected', stream } : { kind: 'not-found' };
  }
  if (candidates.length === 0) return { kind: 'none' };
  const [only] = candidates;
  if (candidates.length === 1 && only) return { kind: 'selected', stream: only };
  const flagged = candidates.filter((stream) => stream.dispositions.includes('default'));
  const [defaulted] = flagged;
  if (flagged.length === 1 && defaulted) return { kind: 'selected', stream: defaulted };
  return { kind: 'choice-required', candidates };
}

// ---------------------------------------------------------------------------------------------
// Cache

interface CachedInventory {
  readonly assetSha256: string;
  readonly sourceSizeBytes: number;
  readonly sourceMtimeMs: number;
  readonly inventory: StreamInventory;
}

export interface StreamInventoryAsset {
  readonly sha256: string;
  readonly locator: string;
}

/**
 * Inventories cached under the machine-local derived directory, keyed by the asset fingerprint
 * and schema version. A new fingerprint or schema version recomputes; so does a file whose size
 * or modification time differs from the cached probe (a hint, not proof of identity). Entries are
 * a few kilobytes each and rebuildable, so no lease or eviction is needed. Writes are atomic and
 * best-effort: a failed write never fails the request.
 */
export class StreamInventoryStore {
  readonly #cacheDir: string | null;
  readonly #probe: typeof probeStreamInventory;
  readonly #inflight = new Map<string, Promise<StreamInventory>>();

  constructor(options: { cacheDir: string | null; probe?: typeof probeStreamInventory }) {
    this.#cacheDir = options.cacheDir;
    this.#probe = options.probe ?? probeStreamInventory;
  }

  static cacheKey(assetSha256: string): string {
    return buildDerivedCacheKey({
      fingerprint: assetSha256,
      profile: 'stream-inventory',
      algorithmVersion: `inventory-v${String(STREAM_INVENTORY_SCHEMA_VERSION)}`,
    });
  }

  async get(asset: StreamInventoryAsset): Promise<StreamInventory> {
    if (!SHA256_PATTERN.test(asset.sha256)) throw new StreamInventoryError('FILE_UNAVAILABLE');
    let stat: fs.Stats;
    try {
      stat = fs.statSync(asset.locator);
      if (!stat.isFile()) throw new Error('not a regular file');
    } catch {
      throw new StreamInventoryError('FILE_UNAVAILABLE');
    }
    const key = StreamInventoryStore.cacheKey(asset.sha256);
    const flightKey = `${key}\0${String(stat.size)}\0${String(stat.mtimeMs)}`;
    const cached = this.#read(key, asset.sha256, stat);
    if (cached) return cached;
    let pending = this.#inflight.get(flightKey);
    if (!pending) {
      pending = this.#probe(asset.locator, asset.sha256)
        .then((inventory) => {
          this.#write(key, {
            assetSha256: asset.sha256,
            sourceSizeBytes: stat.size,
            sourceMtimeMs: stat.mtimeMs,
            inventory,
          });
          return inventory;
        })
        .finally(() => this.#inflight.delete(flightKey));
      this.#inflight.set(flightKey, pending);
    }
    return pending;
  }

  #file(key: string): string | null {
    return this.#cacheDir ? path.join(this.#cacheDir, `${key}.json`) : null;
  }

  #read(key: string, sha256: string, stat: fs.Stats): StreamInventory | null {
    const file = this.#file(key);
    if (!file) return null;
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CachedInventory> | null;
      if (
        entry &&
        entry.assetSha256 === sha256 &&
        entry.sourceSizeBytes === stat.size &&
        entry.sourceMtimeMs === stat.mtimeMs &&
        entry.inventory?.schemaVersion === STREAM_INVENTORY_SCHEMA_VERSION &&
        entry.inventory.assetSha256 === sha256 &&
        Array.isArray(entry.inventory.streams)
      ) {
        return entry.inventory;
      }
    } catch {
      // Missing or unreadable cache entry: probe again.
    }
    return null;
  }

  #write(key: string, entry: CachedInventory): void {
    const file = this.#file(key);
    if (!file) return;
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(entry), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch {
      fs.rmSync(temp, { force: true });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Route

/** Matches `/api/projects/<projectId>/media/<assetId>/streams`. */
export const MEDIA_STREAMS_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})\/streams$/;

function refuse(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

const STATUS_FOR_ERROR: Readonly<Record<StreamInventoryErrorCode, number>> = {
  FILE_UNAVAILABLE: 404,
  PROBE_FAILED: 422,
  PROBE_UNREADABLE: 422,
  PROBE_OUTPUT_TOO_LARGE: 422,
  PROBE_TIMEOUT: 504,
};

/** Read-only stream inventory for one registered asset, behind the per-asset media grant. */
export function serveMediaStreams(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly url: URL;
    readonly metadata: ProjectMetadata;
    readonly projectId: string;
    readonly assetId: string;
    readonly signer: MediaGrantSigner;
    readonly store: StreamInventoryStore;
  },
): void {
  if (req.method !== 'GET') {
    refuse(res, 405, 'METHOD_NOT_ALLOWED');
    return;
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    refuse(res, 403, 'FORBIDDEN_ORIGIN');
    return;
  }
  const { metadata, projectId, assetId } = input;
  if (
    projectId !== metadata.projectId ||
    !input.signer.verify(input.url.searchParams.get('grant'), projectId, assetId)
  ) {
    refuse(res, 401, 'UNAUTHORIZED');
    return;
  }
  const asset = metadata.assets.find((item) => item.assetId === assetId);
  if (!asset || !derivableMediaType(asset)) {
    refuse(res, 404, 'NOT_FOUND');
    return;
  }
  input.store.get(asset).then(
    (inventory) => {
      if (res.destroyed) return;
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'private, no-cache',
        'x-content-type-options': 'nosniff',
      });
      res.end(JSON.stringify(inventory));
    },
    (error: unknown) => {
      if (res.headersSent) return;
      const code = error instanceof StreamInventoryError ? error.code : 'PROBE_FAILED';
      refuse(res, STATUS_FOR_ERROR[code], code);
    },
  );
}
