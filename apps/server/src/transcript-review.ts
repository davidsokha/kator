import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CUE_REVIEW_STATUSES,
  TRANSCRIPT_REVIEW_SCHEMA_VERSION,
  type CueReview,
  type CueReviewEdit,
  type CueReviewStatus,
  type SourceTranscript,
  type TranscriptReview,
  type TranscriptReviewErrorCode,
} from '@kator/contracts';
import { MAX_TRANSCRIPT_CUE_CHARS, MAX_TRANSCRIPT_SPEAKER_CHARS } from '@kator/core';

/**
 * Durable review overlays (ADR-M1-01, M1-E). A person's corrections and review marks are user
 * work and cannot be rebuilt, so they are stored here and not in a derived cache: the directory
 * is never touched by cache cleanup, writes are atomic, every change is version-checked, and a
 * stored review that is newer than this build understands is refused, never read or overwritten.
 * Storage failure is an error; there is no in-memory fallback that would only pretend to save.
 */

export const MAX_REVIEW_EDITS_PER_REQUEST = 2000;
export const MAX_REVIEW_NOTE_CHARS = 500;
const MAX_REVIEW_FILE_BYTES = 16 * 1024 * 1024;
const TRANSCRIPT_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export class TranscriptReviewError extends Error {
  readonly code: TranscriptReviewErrorCode;
  /** For `REVIEW_VERSION_CONFLICT`: the version the store holds now. */
  readonly currentVersion: number | null;
  constructor(code: TranscriptReviewErrorCode, currentVersion: number | null = null) {
    super(code);
    this.name = 'TranscriptReviewError';
    this.code = code;
    this.currentVersion = currentVersion;
  }
}

function emptyReview(transcript: SourceTranscript): TranscriptReview {
  return {
    schemaVersion: TRANSCRIPT_REVIEW_SCHEMA_VERSION,
    transcriptId: transcript.transcriptId,
    baseContentHash: transcript.contentHash,
    version: 0,
    cues: {},
  };
}

/** Control characters out, line endings normalized; everything else is the person's text. */
function cleanText(raw: string, limit: number): string {
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  if ([...text].length > limit) throw new TranscriptReviewError('REVIEW_INVALID');
  return text;
}

function isStatus(value: unknown): value is CueReviewStatus {
  return typeof value === 'string' && (CUE_REVIEW_STATUSES as readonly string[]).includes(value);
}

/** Validates the shape of untrusted JSON as edits. */
export function parseReviewEdits(raw: unknown): CueReviewEdit[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_REVIEW_EDITS_PER_REQUEST) {
    throw new TranscriptReviewError('REVIEW_INVALID');
  }
  const allowed = new Set(['cueId', 'text', 'speaker', 'status', 'note']);
  return raw.map((item): CueReviewEdit => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new TranscriptReviewError('REVIEW_INVALID');
    }
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some((key) => !allowed.has(key))) {
      throw new TranscriptReviewError('REVIEW_INVALID');
    }
    const { cueId, text, speaker, status, note } = record;
    if (typeof cueId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(cueId)) {
      throw new TranscriptReviewError('REVIEW_INVALID');
    }
    const nullableString = (value: unknown) =>
      value === undefined || value === null || typeof value === 'string';
    if (!nullableString(text) || !nullableString(speaker) || !nullableString(note)) {
      throw new TranscriptReviewError('REVIEW_INVALID');
    }
    if (status !== undefined && !isStatus(status))
      throw new TranscriptReviewError('REVIEW_INVALID');
    return {
      cueId,
      ...(text !== undefined ? { text: text as string | null } : {}),
      ...(speaker !== undefined ? { speaker: speaker as string | null } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(note !== undefined ? { note: note as string | null } : {}),
    };
  });
}

export class TranscriptReviewStore {
  readonly #dir: string;

  constructor(options: { dir: string }) {
    this.#dir = options.dir;
  }

  #file(transcriptId: string): string {
    if (!TRANSCRIPT_ID_RE.test(transcriptId)) throw new TranscriptReviewError('REVIEW_INVALID');
    return path.join(this.#dir, `${transcriptId}.json`);
  }

  /** The stored review, or an empty one at version 0. Refuses a review for different content. */
  get(transcript: SourceTranscript): TranscriptReview {
    const file = this.#file(transcript.transcriptId);
    let text: string;
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_REVIEW_FILE_BYTES) {
        throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
      }
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error instanceof TranscriptReviewError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyReview(transcript);
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
    const record = parsed as Partial<TranscriptReview> | null;
    if (!record || typeof record !== 'object') {
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
    if (record.schemaVersion !== TRANSCRIPT_REVIEW_SCHEMA_VERSION) {
      throw new TranscriptReviewError('REVIEW_UNSUPPORTED_VERSION');
    }
    if (
      record.transcriptId !== transcript.transcriptId ||
      record.baseContentHash !== transcript.contentHash
    ) {
      throw new TranscriptReviewError('REVIEW_BASE_MISMATCH');
    }
    if (
      !Number.isSafeInteger(record.version) ||
      !record.cues ||
      typeof record.cues !== 'object' ||
      Array.isArray(record.cues)
    ) {
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
    return record as TranscriptReview;
  }

  /**
   * Applies edits atomically: all of them or none. `expectedVersion` must equal the stored
   * version, so a write made from a stale view is refused instead of overwriting newer work.
   * The read, check and write happen without yielding, so no other request interleaves.
   */
  update(
    transcript: SourceTranscript,
    expectedVersion: number,
    edits: readonly CueReviewEdit[],
  ): TranscriptReview {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
      throw new TranscriptReviewError('REVIEW_INVALID');
    }
    const current = this.get(transcript);
    if (current.version !== expectedVersion) {
      throw new TranscriptReviewError('REVIEW_VERSION_CONFLICT', current.version);
    }
    const cueIds = new Set(transcript.cues.map((cue) => cue.cueId));
    const next: Record<string, CueReview> = { ...current.cues };
    let changed = false;
    for (const edit of edits) {
      if (!cueIds.has(edit.cueId)) throw new TranscriptReviewError('REVIEW_INVALID');
      const before = next[edit.cueId] ?? { status: 'unreviewed' as const };
      const entry: { -readonly [K in keyof CueReview]: CueReview[K] } = { ...before };
      if (edit.text !== undefined) {
        if (edit.text === null) delete entry.text;
        else entry.text = cleanText(edit.text, MAX_TRANSCRIPT_CUE_CHARS);
      }
      if (edit.speaker !== undefined) {
        if (edit.speaker === null) entry.speaker = null;
        else entry.speaker = cleanText(edit.speaker, MAX_TRANSCRIPT_SPEAKER_CHARS);
      }
      if (edit.status !== undefined) entry.status = edit.status;
      if (edit.note !== undefined) {
        if (edit.note === null || edit.note === '') delete entry.note;
        else entry.note = cleanText(edit.note, MAX_REVIEW_NOTE_CHARS);
      }
      const isDefault =
        entry.status === 'unreviewed' &&
        entry.text === undefined &&
        entry.speaker === undefined &&
        entry.note === undefined;
      if (isDefault) {
        if (next[edit.cueId] !== undefined) {
          delete next[edit.cueId];
          changed = true;
        }
      } else if (JSON.stringify(before) !== JSON.stringify(entry)) {
        next[edit.cueId] = entry;
        changed = true;
      }
    }
    if (!changed) return current;
    const review: TranscriptReview = {
      ...current,
      version: current.version + 1,
      cues: next,
    };
    this.#write(transcript.transcriptId, review);
    return review;
  }

  /** Deletes this transcript's review overlay, if one exists. */
  remove(transcriptId: string): void {
    if (!TRANSCRIPT_ID_RE.test(transcriptId)) return;
    try {
      fs.rmSync(this.#file(transcriptId), { force: true });
    } catch {
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
  }

  #write(transcriptId: string, review: TranscriptReview): void {
    const target = this.#file(transcriptId);
    const tmp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
      const fd = fs.openSync(tmp, 'w', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(review));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, target);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw new TranscriptReviewError('REVIEW_STORAGE_UNAVAILABLE');
    }
  }
}

export const REVIEW_ERROR_STATUS: Readonly<Record<TranscriptReviewErrorCode, number>> = {
  REVIEW_INVALID: 400,
  REVIEW_TRANSCRIPT_NOT_FOUND: 404,
  REVIEW_TRANSCRIPT_STALE: 409,
  REVIEW_VERSION_CONFLICT: 409,
  REVIEW_BASE_MISMATCH: 409,
  REVIEW_UNSUPPORTED_VERSION: 422,
  REVIEW_STORAGE_UNAVAILABLE: 507,
};
