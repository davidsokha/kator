import fs from 'node:fs';
import path from 'node:path';
import { TELEMETRY_CRASH_CODES, type TelemetryCrashCode } from '@kator/contracts';

const CRASH_FILE_NAME = 'crashes.ndjson';
const CRASH_TMP_FILE_NAME = 'crashes.ndjson.tmp';
const CRASH_MAX_BYTES = 64 * 1024;
const CRASH_MAX_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_CRASH_CODES = new Set<string>(TELEMETRY_CRASH_CODES);
const ALLOWED_CRASH_KEYS = new Set<string>(['utcDay', 'code']);

export interface CrashRecord {
  readonly utcDay: string;
  readonly code: TelemetryCrashCode;
}

export interface CrashCountEntry {
  readonly code: TelemetryCrashCode;
  readonly count: number;
}

export function isTelemetryCrashCode(value: unknown): value is TelemetryCrashCode {
  return typeof value === 'string' && ALLOWED_CRASH_CODES.has(value);
}

/**
 * Strictly validates a crash record against the closed `{ utcDay, code }` schema.
 * Rejects any extra field (stack traces, stderr, messages, paths) or invalid value.
 */
export function projectCrashRecord(raw: unknown): CrashRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 2) return null;
  for (const key of keys) {
    if (!ALLOWED_CRASH_KEYS.has(key)) return null;
  }
  const utcDay = obj['utcDay'];
  const code = obj['code'];
  if (typeof utcDay !== 'string' || !UTC_DAY_RE.test(utcDay)) return null;
  if (!isTelemetryCrashCode(code)) return null;
  return { utcDay, code };
}

export function crashFilePath(diagnosticsDir: string): string {
  return path.join(diagnosticsDir, CRASH_FILE_NAME);
}

function parseLines(raw: string, cutoffUtcDay: string): CrashRecord[] {
  const out: CrashRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const record = projectCrashRecord(JSON.parse(trimmed));
      if (record && record.utcDay >= cutoffUtcDay) {
        out.push(record);
      }
    } catch {
      // Skip corrupt or unallowlisted lines fail-closed.
    }
  }
  return out;
}

/**
 * Appends one closed-allowlist crash record (`{ utcDay, code }`) to `<diagnosticsDir>/crashes.ndjson`.
 * Never throws and enforces bounded file size and retention.
 */
export function appendCrashRecord(
  diagnosticsDir: string,
  code: TelemetryCrashCode,
  utcDay: string,
  nowMs: number = Date.now(),
): boolean {
  if (!isTelemetryCrashCode(code) || !UTC_DAY_RE.test(utcDay)) return false;
  const file = crashFilePath(diagnosticsDir);
  const line = `${JSON.stringify({ utcDay, code })}\n`;
  try {
    fs.mkdirSync(diagnosticsDir, { recursive: true });
    let existingSize = 0;
    try {
      existingSize = fs.statSync(file).size;
    } catch {
      existingSize = 0;
    }
    if (existingSize + Buffer.byteLength(line, 'utf8') > CRASH_MAX_BYTES) {
      const cutoffUtcDay = new Date(nowMs - CRASH_MAX_RETENTION_DAYS * DAY_MS)
        .toISOString()
        .slice(0, 10);
      const retained = parseLines(fs.readFileSync(file, 'utf8'), cutoffUtcDay);
      retained.push({ utcDay, code });
      const lines = retained.map((r) => `${JSON.stringify(r)}\n`);
      let total = lines.reduce((sum, item) => sum + Buffer.byteLength(item, 'utf8'), 0);
      let start = 0;
      while (start < lines.length && total > CRASH_MAX_BYTES) {
        total -= Buffer.byteLength(lines[start]!, 'utf8');
        start += 1;
      }
      const tmpFile = path.join(diagnosticsDir, CRASH_TMP_FILE_NAME);
      fs.writeFileSync(tmpFile, lines.slice(start).join(''), 'utf8');
      fs.renameSync(tmpFile, file);
      return true;
    }
    fs.appendFileSync(file, line, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** Removes crash records past the retention limit. A record from another process may be added
 * meanwhile, so the file is only rewritten when something expired. Never throws. */
export function pruneCrashRecords(diagnosticsDir: string, maxDays: number, nowMs: number): void {
  const file = crashFilePath(diagnosticsDir);
  try {
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, 'utf8');
    const cutoffUtcDay = new Date(nowMs - maxDays * DAY_MS).toISOString().slice(0, 10);
    const retained = parseLines(raw, cutoffUtcDay)
      .map((record) => `${JSON.stringify(record)}\n`)
      .join('');
    if (retained === raw) return;
    const tmpFile = path.join(diagnosticsDir, CRASH_TMP_FILE_NAME);
    fs.writeFileSync(tmpFile, retained, 'utf8');
    fs.renameSync(tmpFile, file);
  } catch {
    // The next prune tries again.
  }
}

/**
 * Reads closed-allowlist crash counts for a single UTC day, ordered stably by
 * `TELEMETRY_CRASH_CODES`, omitting zero-count entries.
 */
export function readCrashCountsForDay(diagnosticsDir: string, utcDay: string): CrashCountEntry[] {
  if (!UTC_DAY_RE.test(utcDay)) return [];
  const file = crashFilePath(diagnosticsDir);
  try {
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const counts = new Map<TelemetryCrashCode, number>();
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const record = projectCrashRecord(JSON.parse(trimmed));
        if (!record || record.utcDay !== utcDay) continue;
        counts.set(record.code, (counts.get(record.code) ?? 0) + 1);
      } catch {
        // Ignore malformed lines fail-closed.
      }
    }
    const entries: CrashCountEntry[] = [];
    for (const code of TELEMETRY_CRASH_CODES) {
      const count = counts.get(code) ?? 0;
      if (count > 0) entries.push({ code, count });
    }
    return entries;
  } catch {
    return [];
  }
}
