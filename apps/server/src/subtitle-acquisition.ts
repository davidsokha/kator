import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SOURCE_TRANSCRIPT_SCHEMA_VERSION,
  type ProjectMetadata,
  type RationalTime,
  type SourceTranscript,
  type StreamInventory,
  type SubtitleAcquisitionErrorCode,
  type TranscriptCue,
  type TranscriptLanguage,
  type TranscriptOrigin,
  type TranscriptStatus,
} from '@kator/contracts';
import {
  MAX_SUBTITLE_BYTES,
  SUBTITLE_PARSER_VERSION,
  SubtitleParseError,
  createRationalTime,
  decodeSubtitleBytes,
  parseSrtSource,
  parseSubtitleSource,
  rationalTimeToSeconds,
  shiftSubtitleCues,
  subtitleFormatForExtension,
  type ParsedSubtitles,
} from '@kator/core';
import { withSharedMediaJobSlot } from './media-job-slot.js';
import { sha256FileContents } from './media-import.js';
import { resolveRuntimeTool } from './runtime-tools.js';

/**
 * Subtitle acquisition (ADR-M1-01, M1-C): turns an external SRT/WebVTT/ASS file, or an embedded
 * text subtitle stream, into an acquired source transcript. Acquired transcripts are derived
 * analysis: rebuildable from a source that still matches, immutable once written, and never part
 * of the composition. Review overlays and caption application belong to M1-E.
 */

const EXTRACT_TIMEOUT_MS = 60_000;
const MAX_OFFSET_SECONDS = 24 * 60 * 60;
const LANGUAGE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_STORED_TRANSCRIPTS = 500;

export class SubtitleAcquisitionError extends Error {
  readonly code: SubtitleAcquisitionErrorCode;
  /** A validated codec token, only for unsupported-stream refusals. */
  readonly codecName: string | null;

  constructor(code: SubtitleAcquisitionErrorCode, codecName: string | null = null) {
    // The message is the closed code: tool and file text can hold paths and is never kept.
    super(code);
    this.name = 'SubtitleAcquisitionError';
    this.code = code;
    this.codecName = codecName;
  }
}

export const SUBTITLE_ERROR_STATUS: Readonly<Record<SubtitleAcquisitionErrorCode, number>> = {
  ASSET_NOT_FOUND: 404,
  SUBTITLE_FILE_UNAVAILABLE: 404,
  SUBTITLE_FILE_TOO_LARGE: 413,
  SUBTITLE_ENCODING_UNSUPPORTED: 422,
  SUBTITLE_FORMAT_UNSUPPORTED: 422,
  SUBTITLE_FORMAT_INVALID: 422,
  SUBTITLE_NO_CUES: 422,
  SUBTITLE_OFFSET_INVALID: 400,
  SUBTITLE_STREAM_NOT_FOUND: 404,
  SUBTITLE_STREAM_UNSUPPORTED: 422,
  SUBTITLE_EXTRACTION_FAILED: 422,
  SUBTITLE_EXTRACTION_TIMEOUT: 504,
  OCR_MODEL_NOT_INSTALLED: 409,
  OCR_SOURCE_UNSUPPORTED: 422,
  OCR_WORKER_UNAVAILABLE: 503,
  OCR_QUEUE_FULL: 503,
  OCR_FAILED: 422,
  OCR_TIMEOUT: 504,
  OCR_CANCELLED: 503,
  OCR_INVALID_OUTPUT: 422,
  OCR_SOURCE_CHANGED: 409,
  OCR_NO_CUES: 422,
  OCR_REGION_INVALID: 400,
  OCR_SAMPLE_TIME_INVALID: 400,
  ASR_MODEL_NOT_INSTALLED: 409,
  ASR_SOURCE_UNSUPPORTED: 422,
  ASR_WORKER_UNAVAILABLE: 503,
  ASR_QUEUE_FULL: 503,
  ASR_FAILED: 422,
  ASR_TIMEOUT: 504,
  ASR_CANCELLED: 503,
  ASR_INVALID_OUTPUT: 422,
  ASR_SOURCE_CHANGED: 409,
  ASR_NO_CUES: 422,
  ASR_OUTPUT_UNRELIABLE: 422,
  ASR_RANGE_INVALID: 400,
  TRANSCRIPT_STORAGE_UNAVAILABLE: 503,
};

export interface AcquisitionAsset {
  readonly assetId: string;
  readonly sha256: string;
  readonly locator: string;
}

// ---------------------------------------------------------------------------------------------
// Building a transcript

/** A signed alignment offset, strictly validated and limited to a day either way. */
export function parseOffset(raw: unknown): RationalTime | null {
  if (raw === undefined || raw === null) return null;
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const ticks = record?.['ticks'];
  const rateNumerator = record?.['rateNumerator'];
  const rateDenominator = record?.['rateDenominator'];
  if (
    typeof ticks !== 'string' ||
    !/^-?\d{1,15}$/.test(ticks) ||
    typeof rateNumerator !== 'number' ||
    typeof rateDenominator !== 'number'
  ) {
    throw new SubtitleAcquisitionError('SUBTITLE_OFFSET_INVALID');
  }
  try {
    const offset = createRationalTime(ticks, rateNumerator, rateDenominator);
    if (Math.abs(rationalTimeToSeconds(offset)) > MAX_OFFSET_SECONDS) throw new Error('range');
    return offset;
  } catch {
    throw new SubtitleAcquisitionError('SUBTITLE_OFFSET_INVALID');
  }
}

function userLanguage(raw: unknown): TranscriptLanguage {
  return typeof raw === 'string' && LANGUAGE_PATTERN.test(raw)
    ? { tag: raw, basis: 'user' }
    : { tag: null, basis: 'unknown' };
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function transcriptIdFor(assetSha256: string, origin: TranscriptOrigin): string {
  const identity =
    origin.kind === 'external-file'
      ? [
          'file',
          origin.fileSha256,
          origin.format,
          origin.offset
            ? `${origin.offset.ticks}/${String(origin.offset.rateNumerator)}/${String(origin.offset.rateDenominator)}`
            : '',
        ]
      : origin.kind === 'embedded'
        ? ['stream', String(origin.streamIndex), origin.codecName]
        : origin.kind === 'ocr'
          ? [
              'ocr',
              origin.engine,
              origin.engineVersion,
              origin.model.id,
              origin.model.detSha256,
              origin.model.recSha256,
              origin.model.dictSha256,
              ...(origin.region
                ? [
                    `${String(origin.region.x)},${String(origin.region.y)},${String(origin.region.w)},${String(origin.region.h)}`,
                  ]
                : []),
            ]
          : [
              'asr',
              origin.engine,
              origin.engineVersion,
              origin.mode,
              origin.model.id,
              origin.model.modelSha256,
              ...(origin.model.id === 'sensevoice-small' ? [origin.model.tokensSha256] : []),
              ...(origin.range
                ? [`${String(origin.range.startMs)}-${String(origin.range.endMs)}`]
                : []),
            ];
  return `tr-${sha256Text(['kator-transcript-v1', assetSha256, origin.parserVersion, ...identity].join('\0')).slice(0, 32)}`;
}

function buildTranscriptFrom(input: {
  readonly asset: { readonly assetId: string; readonly sha256: string };
  readonly origin: TranscriptOrigin;
  readonly language: TranscriptLanguage;
  readonly timePrecision: { readonly rateNumerator: number; readonly rateDenominator: number };
  readonly cues: readonly {
    readonly start: RationalTime;
    readonly end: RationalTime;
    readonly text: string;
    readonly speaker: string | null;
  }[];
  readonly report: SourceTranscript['report'];
}): SourceTranscript {
  const cues: TranscriptCue[] = input.cues.map((cue, position) => ({
    cueId: `cue-${String(position + 1).padStart(5, '0')}`,
    ordinal: position + 1,
    start: cue.start,
    end: cue.end,
    text: cue.text,
    speaker: cue.speaker,
  }));
  const asset = { assetId: input.asset.assetId, sha256: input.asset.sha256 };
  const timePrecision = input.timePrecision;
  return {
    schemaVersion: SOURCE_TRANSCRIPT_SCHEMA_VERSION,
    transcriptId: transcriptIdFor(asset.sha256, input.origin),
    supersedes: null,
    asset,
    origin: input.origin,
    language: input.language,
    timePrecision,
    cues,
    report: input.report,
    contentHash: sha256Text(
      JSON.stringify({
        asset,
        origin: input.origin,
        language: input.language,
        timePrecision,
        cues,
      }),
    ),
  };
}

function buildTranscript(input: {
  readonly asset: { readonly assetId: string; readonly sha256: string };
  readonly origin: TranscriptOrigin;
  readonly language: TranscriptLanguage;
  readonly parsed: ParsedSubtitles;
}): SourceTranscript {
  return buildTranscriptFrom({
    asset: input.asset,
    origin: input.origin,
    language: input.language,
    timePrecision: input.parsed.precision,
    cues: input.parsed.cues,
    report: input.parsed.report,
  });
}

/** Builds an immutable OCR transcript from validated worker cues; timestamps are source milliseconds. */
export function buildOcrTranscript(input: {
  readonly asset: { readonly assetId: string; readonly sha256: string };
  readonly origin: Extract<TranscriptOrigin, { kind: 'ocr' }>;
  readonly language: TranscriptLanguage;
  readonly cues: readonly {
    readonly startMs: number;
    readonly endMs: number;
    readonly text: string;
  }[];
}): SourceTranscript {
  return buildTranscriptFrom({
    asset: input.asset,
    origin: input.origin,
    language: input.language,
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: input.cues.map((cue) => ({
      start: createRationalTime(BigInt(cue.startMs), 1000, 1),
      end: createRationalTime(BigInt(cue.endMs), 1000, 1),
      text: cue.text,
      speaker: null,
    })),
    report: {
      dropped: 0,
      ignoredConstructs: {},
      warnings: ['OCR timing reflects when subtitles appear on screen, not spoken-word timing.'],
      truncated: false,
    },
  });
}

/** Builds an immutable ASR transcript from validated worker segments; timestamps are source milliseconds. */
export function buildAsrTranscript(input: {
  readonly asset: { readonly assetId: string; readonly sha256: string };
  readonly origin: Extract<TranscriptOrigin, { kind: 'asr' }>;
  readonly language: TranscriptLanguage;
  readonly cues: readonly {
    readonly startMs: number;
    readonly endMs: number;
    readonly text: string;
  }[];
}): SourceTranscript {
  return buildTranscriptFrom({
    asset: input.asset,
    origin: input.origin,
    language: input.language,
    timePrecision: { rateNumerator: 1000, rateDenominator: 1 },
    cues: input.cues.map((cue) => ({
      start: createRationalTime(BigInt(cue.startMs), 1000, 1),
      end: createRationalTime(BigInt(cue.endMs), 1000, 1),
      text: cue.text,
      speaker: null,
    })),
    report: {
      dropped: 0,
      ignoredConstructs: {},
      warnings: ['ASR draft timestamps require human review before final alignment.'],
      truncated: false,
    },
  });
}

function parseOrRefuse(run: () => ParsedSubtitles): ParsedSubtitles {
  try {
    return run();
  } catch (error) {
    if (error instanceof SubtitleParseError) {
      throw new SubtitleAcquisitionError(error.code);
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// External files

/**
 * Acquires an external subtitle file for an asset. `filePath` must already be resolved and
 * authorized by the caller. The file is read once, hashed, decoded and parsed in TypeScript; it
 * is never passed to FFmpeg or changed.
 */
export async function acquireExternalSubtitle(input: {
  readonly asset: AcquisitionAsset;
  readonly filePath: string;
  readonly offset?: RationalTime | null;
  readonly language?: unknown;
}): Promise<{ readonly transcript: SourceTranscript; readonly locator: string }> {
  const format = subtitleFormatForExtension(path.extname(input.filePath));
  if (!format) throw new SubtitleAcquisitionError('SUBTITLE_FORMAT_UNSUPPORTED');
  let bytes: Buffer;
  try {
    const stat = fs.statSync(input.filePath);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (stat.size > MAX_SUBTITLE_BYTES)
      throw new SubtitleAcquisitionError('SUBTITLE_FILE_TOO_LARGE');
    bytes = fs.readFileSync(input.filePath);
  } catch (error) {
    if (error instanceof SubtitleAcquisitionError) throw error;
    throw new SubtitleAcquisitionError('SUBTITLE_FILE_UNAVAILABLE');
  }
  // The bytes just read are the bytes hashed and parsed, so the identity matches the content.
  const fileSha256 = createHash('sha256').update(bytes).digest('hex');
  const text = decodeSubtitleBytes(bytes);
  if (text === null) throw new SubtitleAcquisitionError('SUBTITLE_ENCODING_UNSUPPORTED');
  const offset = input.offset ?? null;
  let parsed = parseOrRefuse(() => parseSubtitleSource(format, text));
  if (offset) parsed = parseOrRefuse(() => shiftSubtitleCues(parsed, offset));
  return {
    transcript: buildTranscript({
      asset: input.asset,
      origin: {
        kind: 'external-file',
        fileSha256,
        format,
        offset,
        parserVersion: SUBTITLE_PARSER_VERSION,
      },
      language: userLanguage(input.language),
      parsed,
    }),
    locator: input.filePath,
  };
}

// ---------------------------------------------------------------------------------------------
// Embedded streams

let ffmpegVersion: Promise<string | null> | null = null;

/** FFmpeg's version token, read once. Null when it cannot be read. */
function readFfmpegVersion(): Promise<string | null> {
  ffmpegVersion ??= new Promise((resolve) => {
    execFile(
      resolveRuntimeTool('ffmpeg'),
      ['-version'],
      { encoding: 'utf8', timeout: 10_000, windowsHide: true },
      (error, out) => {
        const token = error ? null : /^ffmpeg version (\S{1,64})/.exec(out)?.[1];
        resolve(token && /^[A-Za-z0-9_.+~-]+$/.test(token) ? token : null);
      },
    );
  });
  return ffmpegVersion;
}

function runExtraction(args: readonly string[], signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      resolveRuntimeTool('ffmpeg'),
      [...args],
      {
        timeout: EXTRACT_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        ...(signal ? { signal } : {}),
      },
      (error) => {
        if (!error) {
          resolve();
        } else if ((error as { killed?: boolean }).killed) {
          reject(new SubtitleAcquisitionError('SUBTITLE_EXTRACTION_TIMEOUT'));
        } else {
          reject(new SubtitleAcquisitionError('SUBTITLE_EXTRACTION_FAILED'));
        }
      },
    );
  });
}

/**
 * Extracts one embedded text subtitle stream through FFmpeg as SRT in a private temporary
 * directory and parses it. Bitmap and unknown codecs are refused with the codec named. The work
 * runs in the shared single media job slot; the original is opened read-only.
 */
export async function acquireEmbeddedSubtitle(input: {
  readonly asset: AcquisitionAsset;
  readonly inventory: StreamInventory;
  readonly streamIndex: number;
  readonly signal?: AbortSignal;
  readonly tempRoot?: string;
}): Promise<{ readonly transcript: SourceTranscript }> {
  const stream = input.inventory.streams.find(
    (item) => item.index === input.streamIndex && item.codecType === 'subtitle',
  );
  if (!stream || !stream.subtitle) throw new SubtitleAcquisitionError('SUBTITLE_STREAM_NOT_FOUND');
  if (!stream.subtitle.supported || !stream.codecName) {
    throw new SubtitleAcquisitionError('SUBTITLE_STREAM_UNSUPPORTED', stream.codecName);
  }
  const source = path.resolve(input.asset.locator);
  try {
    if (!fs.statSync(source).isFile()) throw new Error('not a regular file');
  } catch {
    throw new SubtitleAcquisitionError('SUBTITLE_FILE_UNAVAILABLE');
  }
  const extractorVersion = await readFfmpegVersion();
  const workDir = fs.mkdtempSync(path.join(input.tempRoot ?? os.tmpdir(), 'kator-subtitle-'));
  try {
    const output = path.join(workDir, 'stream.srt');
    try {
      await withSharedMediaJobSlot(
        () =>
          runExtraction(
            [
              '-nostdin',
              '-v',
              'error',
              '-protocol_whitelist',
              'file',
              '-i',
              source,
              '-map',
              `0:${String(stream.index)}`,
              '-vn',
              '-an',
              '-dn',
              '-c:s',
              'srt',
              '-fs',
              String(MAX_SUBTITLE_BYTES),
              '-f',
              'srt',
              output,
            ],
            input.signal,
          ),
        { kind: 'subtitles', signal: input.signal },
      );
    } catch (error) {
      // A full queue, a cancelled job or any tool failure is reported by closed code only.
      if (error instanceof SubtitleAcquisitionError) throw error;
      throw new SubtitleAcquisitionError('SUBTITLE_EXTRACTION_FAILED');
    }
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(output);
    } catch {
      throw new SubtitleAcquisitionError('SUBTITLE_EXTRACTION_FAILED');
    }
    // `-fs` stops writing at the limit without an error, so a full file means it was cut.
    if (bytes.length >= MAX_SUBTITLE_BYTES - 1) {
      throw new SubtitleAcquisitionError('SUBTITLE_FILE_TOO_LARGE');
    }
    const text = decodeSubtitleBytes(bytes);
    if (text === null) throw new SubtitleAcquisitionError('SUBTITLE_ENCODING_UNSUPPORTED');
    const parsed = parseOrRefuse(() => parseSrtSource(text));
    return {
      transcript: buildTranscript({
        asset: input.asset,
        origin: {
          kind: 'embedded',
          streamIndex: stream.index,
          codecName: stream.codecName,
          extractor: 'ffmpeg',
          extractorVersion,
          parserVersion: SUBTITLE_PARSER_VERSION,
        },
        language: stream.language
          ? { tag: stream.language, basis: 'container-tag' }
          : { tag: null, basis: 'unknown' },
        parsed,
      }),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// Derived store and staleness

export interface StoredTranscript {
  readonly transcript: SourceTranscript;
  /** Which source this is, independent of its content: `file:<path>` or `stream:<index>`. */
  readonly sourceKey: string;
  /** The subtitle file's path for external transcripts, used only to check it still matches. */
  readonly locator: string | null;
  readonly acquiredAt: string;
}

export function sourceKeyFor(origin: TranscriptOrigin, locator: string | null): string {
  if (origin.kind === 'external-file') return `file:${locator ?? ''}`;
  if (origin.kind === 'embedded') return `stream:${String(origin.streamIndex)}`;
  if (origin.kind === 'ocr') return `ocr:${origin.engine}`;
  return `asr:${origin.engine}:${origin.mode}`;
}

const TRANSCRIPT_ID_PATTERN = /^tr-[0-9a-f]{32}$/;

/**
 * Acquired transcripts kept under the machine-local derived directory. They are rebuildable from
 * a matching source, so by themselves nothing here is user work. Once a person has reviewed a
 * transcript, the corrections refer to its exact cues, and a changed or missing source file can
 * no longer rebuild them: `pin` therefore also keeps a copy beside the review overlay, in a
 * durable directory that cache cleanup never touches, and reads fall back to it. Ids are
 * deterministic, so acquiring the same source again replaces the cache entry with identical
 * content. When the cache directory is not allowed (inside the project folder) unpinned entries
 * stay in memory for the life of the process.
 */
export class TranscriptStore {
  readonly #dir: string | null;
  readonly #pinnedDir: string | null;
  readonly #memory = new Map<string, StoredTranscript>();

  constructor(options: { cacheDir: string | null; pinnedDir?: string | null }) {
    this.#dir = options.cacheDir;
    this.#pinnedDir = options.pinnedDir ?? null;
  }

  /**
   * Keeps the acquired transcript durably, for as long as a review refers to it. Returns false
   * when it is unknown or cannot be written; the caller must then refuse to store a review.
   */
  pin(id: string): boolean {
    const entry = this.get(id);
    if (!entry || !this.#pinnedDir) return false;
    if (this.#readFile(this.#pinnedFile(id), id)) return true;
    return this.#writeFile(this.#pinnedFile(id), entry);
  }

  /** Stores a transcript, linking it to the earlier one for the same source. */
  put(entry: Omit<StoredTranscript, 'acquiredAt'>): StoredTranscript {
    const id = entry.transcript.transcriptId;
    const previous = this.list()
      .filter(
        (item) =>
          item.transcript.asset.assetId === entry.transcript.asset.assetId &&
          item.sourceKey === entry.sourceKey &&
          item.transcript.transcriptId !== id,
      )
      .sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt))[0];
    const existing = this.get(id);
    const transcript: SourceTranscript = {
      ...entry.transcript,
      supersedes: existing?.transcript.supersedes ?? previous?.transcript.transcriptId ?? null,
    };
    const stored: StoredTranscript = {
      ...entry,
      transcript,
      acquiredAt: existing?.acquiredAt ?? new Date().toISOString(),
    };
    if (this.#dir && !this.#writeFile(path.join(this.#dir, `${id}.json`), stored)) {
      // Report failure instead of returning a transcript that is not on disk.
      throw new SubtitleAcquisitionError('TRANSCRIPT_STORAGE_UNAVAILABLE');
    }
    this.#memory.set(id, stored);
    return stored;
  }

  get(id: string): StoredTranscript | null {
    if (!TRANSCRIPT_ID_PATTERN.test(id)) return null;
    const cached = this.#memory.get(id);
    if (cached) return cached;
    const read =
      (this.#dir ? this.#readFile(path.join(this.#dir, `${id}.json`), id) : null) ??
      (this.#pinnedDir ? this.#readFile(this.#pinnedFile(id), id) : null);
    if (read) this.#memory.set(id, read);
    return read;
  }

  list(): StoredTranscript[] {
    const ids = new Set(this.#memory.keys());
    for (const dir of [this.#dir, this.#pinnedDir]) {
      if (!dir) continue;
      try {
        for (const name of fs.readdirSync(dir)) {
          const id = name.replace(/\.json$/, '');
          if (name.endsWith('.json') && TRANSCRIPT_ID_PATTERN.test(id)) ids.add(id);
          if (ids.size >= MAX_STORED_TRANSCRIPTS) break;
        }
      } catch {
        // No directory yet: only in-memory entries exist.
      }
    }
    return [...ids]
      .map((id) => this.get(id))
      .filter((entry): entry is StoredTranscript => entry !== null)
      .sort((a, b) => b.acquiredAt.localeCompare(a.acquiredAt));
  }

  /**
   * Deletes a transcript's cached and pinned copies from this machine. The caller confirms the
   * id exists before calling; any filesystem failure is reported as a closed storage error.
   */
  remove(id: string): void {
    if (!TRANSCRIPT_ID_PATTERN.test(id)) return;
    this.#memory.delete(id);
    const files = [
      this.#dir ? path.join(this.#dir, `${id}.json`) : null,
      this.#pinnedDir ? this.#pinnedFile(id) : null,
    ];
    for (const file of files) {
      if (!file) continue;
      try {
        fs.rmSync(file, { force: true });
      } catch {
        throw new SubtitleAcquisitionError('TRANSCRIPT_STORAGE_UNAVAILABLE');
      }
    }
  }

  #pinnedFile(id: string): string {
    return path.join(this.#pinnedDir ?? '', `${id}.json`);
  }

  #readFile(file: string, id: string): StoredTranscript | null {
    try {
      const entry = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoredTranscript> | null;
      if (
        entry?.transcript?.schemaVersion === SOURCE_TRANSCRIPT_SCHEMA_VERSION &&
        entry.transcript.transcriptId === id &&
        typeof entry.sourceKey === 'string' &&
        typeof entry.acquiredAt === 'string' &&
        Array.isArray(entry.transcript.cues)
      ) {
        return entry as StoredTranscript;
      }
    } catch {
      // Unreadable entry: treat as absent; acquiring again rewrites it.
    }
    return null;
  }

  #writeFile(file: string, entry: StoredTranscript): boolean {
    const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const handle = fs.openSync(temp, 'w', 0o600);
      try {
        fs.writeFileSync(handle, JSON.stringify(entry));
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.renameSync(temp, file);
      return true;
    } catch {
      fs.rmSync(temp, { force: true });
      return false;
    }
  }
}

/**
 * Whether a transcript still matches what it was acquired from. Only the transcript's own asset
 * and subtitle file are consulted, so replacing one subtitle file never affects another
 * transcript or any media analysis.
 */
export function transcriptStatus(
  stored: StoredTranscript,
  assets: ProjectMetadata['assets'],
): TranscriptStatus {
  const { transcript } = stored;
  const asset = assets.find((item) => item.assetId === transcript.asset.assetId);
  if (!asset) return 'asset-missing';
  if (asset.sha256 !== transcript.asset.sha256) return 'asset-changed';
  if (transcript.origin.kind === 'external-file') {
    try {
      const stat = fs.statSync(stored.locator ?? '');
      if (!stat.isFile()) return 'source-file-missing';
      if (stat.size > MAX_SUBTITLE_BYTES) return 'source-file-changed';
      return sha256FileContents(stored.locator ?? '') === transcript.origin.fileSha256
        ? 'current'
        : 'source-file-changed';
    } catch {
      return 'source-file-missing';
    }
  }
  return 'current';
}
