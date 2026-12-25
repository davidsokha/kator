import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as SqliteTypes from 'node:sqlite';
import { ServerOperationError } from './project/project-manager.js';

// See sqlite-store.ts: loaded at run time so that importing types prints no warning.
const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof SqliteTypes;

const SQLITE_BUSY = 5;

/** Where a running Kator can be reached for one project, for commands such as `kator export`. */
export interface OpenProjectRecord {
  readonly version: 1;
  readonly pid: number;
  readonly serverUrl: string;
  readonly projectId: string;
  /** Works only for the routes in command-access.ts; never the editor's token. */
  readonly commandKey: string;
}

export class ProjectInUseError extends ServerOperationError {
  constructor() {
    super(
      'PROJECT_IN_USE',
      'This project is already open in another Kator window or command. Close it there, then try again.',
      409,
    );
  }
}

function lockPaths(stateDir: string, projectDir: string): { lock: string; record: string } {
  // The native call also returns the real letter case, so `e:\Film` and `E:\film` are one project.
  const id = crypto
    .createHash('sha256')
    .update(fs.realpathSync.native(projectDir))
    .digest('hex')
    .slice(0, 24);
  const base = path.join(stateDir, 'open-projects', id);
  return { lock: `${base}.sqlite`, record: `${base}.json` };
}

/**
 * Keeps a project open in one process at a time. The lock is an SQLite file lock held for as long
 * as the project is open. The operating system drops it when the process ends, also after a crash,
 * so a lock is never left behind and no process ID has to be trusted. The empty lock file stays:
 * removing it would let two processes lock two different files.
 */
export class ProjectLock {
  readonly #db: SqliteTypes.DatabaseSync;
  readonly #recordFile: string;
  #released = false;

  private constructor(db: SqliteTypes.DatabaseSync, recordFile: string) {
    this.#db = db;
    this.#recordFile = recordFile;
  }

  /** Throws ProjectInUseError when the project is still open elsewhere after `waitMs`. */
  static acquire(stateDir: string, projectDir: string, waitMs = 0): ProjectLock {
    const { lock, record } = lockPaths(stateDir, projectDir);
    fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
    const db = new sqlite.DatabaseSync(lock);
    try {
      db.exec(`PRAGMA busy_timeout = ${String(Math.max(0, Math.trunc(waitMs)))}`);
      db.exec('BEGIN EXCLUSIVE');
      // Left by a process that crashed: nobody else can be using it now.
      fs.rmSync(record, { force: true });
    } catch (err) {
      db.close();
      if ((err as { errcode?: unknown }).errcode === SQLITE_BUSY) throw new ProjectInUseError();
      throw err;
    }
    return new ProjectLock(db, record);
  }

  /** Lets commands find this process. Readable only by this user, and gone once released. */
  publish(info: Omit<OpenProjectRecord, 'version' | 'pid'>): void {
    if (this.#released) return;
    const record: OpenProjectRecord = { version: 1, pid: process.pid, ...info };
    const temp = `${this.#recordFile}.${String(process.pid)}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    fs.renameSync(temp, this.#recordFile);
  }

  release(): void {
    if (this.#released) return;
    this.#released = true;
    try {
      fs.rmSync(this.#recordFile, { force: true });
    } catch {
      // The next process to open the project removes it.
    }
    this.#db.close();
  }
}

/** The record of whoever has the project open. Null when there is none, or not yet. */
export function readOpenProject(stateDir: string, projectDir: string): OpenProjectRecord | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(lockPaths(stateDir, projectDir).record, 'utf8'),
    ) as Partial<OpenProjectRecord>;
    return parsed.version === 1 &&
      typeof parsed.serverUrl === 'string' &&
      /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(parsed.serverUrl) &&
      typeof parsed.projectId === 'string' &&
      typeof parsed.commandKey === 'string'
      ? (parsed as OpenProjectRecord)
      : null;
  } catch {
    return null;
  }
}
