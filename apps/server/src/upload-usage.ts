import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SUPPORTED_MEDIA } from '@kator/core';
import type { UploadedCopy, UploadsResponse } from '@kator/contracts';
import { ServerOperationError } from './project/project-manager.js';

/**
 * Lists and removes browser uploads (see media-upload.ts). An upload is the imported original of
 * every project that uses it, so removal is allowed only when no reachable project lists it.
 *
 * `project.json` is enough to decide: registered media stays listed even after a checkpoint is
 * restored. The record below remembers which project folders used which upload, because the
 * recent-projects list is capped and a deleted project leaves nothing else behind.
 */

const UPLOAD_ID = /^[0-9a-f]{64}$/;
const RECORD_FILE = 'usage.json';

export interface KnownProject {
  readonly path: string;
  readonly name: string;
}

type UsageRecord = Record<string, KnownProject[]>;

function readRecord(uploadsDir: string): UsageRecord {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(uploadsDir, RECORD_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  const parsed = JSON.parse(raw) as { schema?: unknown; uploads?: unknown };
  if (parsed?.schema !== 1 || typeof parsed.uploads !== 'object' || !parsed.uploads) {
    throw new Error('Unknown upload record');
  }
  const record: UsageRecord = {};
  for (const [id, projects] of Object.entries(parsed.uploads)) {
    if (!UPLOAD_ID.test(id) || !Array.isArray(projects)) throw new Error('Damaged upload record');
    record[id] = projects.map((item: KnownProject) => {
      if (typeof item?.path !== 'string' || typeof item.name !== 'string')
        throw new Error('Damaged upload record');
      return { path: item.path, name: item.name };
    });
  }
  return record;
}

function writeRecord(uploadsDir: string, record: UsageRecord): void {
  const file = path.join(uploadsDir, RECORD_FILE);
  const temp = `${file}.${String(process.pid)}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify({ schema: 1, uploads: record }, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(temp, file);
}

/** Upload ids a project lists as media; 'missing' without a project there, 'unreadable' if unsure. */
function uploadsOf(projectDir: string): ReadonlySet<string> | 'missing' | 'unreadable' {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(projectDir, 'project.json'), 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable';
  }
  try {
    const { assets } = JSON.parse(raw) as { assets: { locator: string }[] };
    const ids = new Set<string>();
    for (const asset of assets) {
      // Any folder named like an upload counts, so a differently spelled path is never missed.
      for (const part of asset.locator.toLowerCase().split(/[\\/]/))
        if (UPLOAD_ID.test(part)) ids.add(part);
    }
    return ids;
  } catch {
    return 'unreadable';
  }
}

/** Remembers the uploads a project uses. Called when a project opens and after an upload. */
export function recordUploadUse(uploadsDir: string, project: KnownProject): void {
  if (!fs.existsSync(uploadsDir)) return;
  const used = uploadsOf(project.path);
  if (typeof used === 'string' || used.size === 0) return;
  const record = readRecord(uploadsDir);
  for (const id of used) {
    record[id] = [
      ...(record[id] ?? []).filter((item) => item.path !== project.path),
      { path: project.path, name: project.name },
    ];
  }
  writeRecord(uploadsDir, record);
}

export async function listUploads(
  uploadsDir: string,
  recent: readonly KnownProject[],
): Promise<UploadsResponse> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(uploadsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { uploads: [], totalBytes: 0 };
    throw error;
  }
  for (const project of recent) recordUploadUse(uploadsDir, project);
  const record = readRecord(uploadsDir);
  const seen = new Map<string, ReturnType<typeof uploadsOf>>();
  const stateOf = (dir: string) => {
    if (!seen.has(dir)) seen.set(dir, uploadsOf(dir));
    return seen.get(dir)!;
  };

  // A project Kator cannot read may use any upload, so while one is listed nothing is removable.
  const unsure = recent.filter((item) => stateOf(item.path) === 'unreadable');
  const uploads: UploadedCopy[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !UPLOAD_ID.test(entry.name)) continue;
    const dir = path.join(uploadsDir, entry.name);
    const media = (await fsp.readdir(dir, { withFileTypes: true })).filter(
      (item) =>
        item.isFile() && Object.hasOwn(SUPPORTED_MEDIA, path.extname(item.name).toLowerCase()),
    );
    if (media.length === 0) continue;
    let sizeBytes = 0;
    for (const item of media) sizeBytes += (await fsp.stat(path.join(dir, item.name))).size;
    const usedBy = new Set(unsure.map((item) => item.name));
    const missingProjects: string[] = [];
    for (const project of record[entry.name] ?? []) {
      const state = stateOf(project.path);
      if (state === 'missing') missingProjects.push(project.name);
      else if (state === 'unreadable' || state.has(entry.name)) usedBy.add(project.name);
    }
    uploads.push({
      id: entry.name,
      name: media[0]!.name,
      sizeBytes,
      usedBy: [...usedBy],
      missingProjects,
    });
  }
  uploads.sort((a, b) => b.sizeBytes - a.sizeBytes || a.name.localeCompare(b.name));
  return { uploads, totalBytes: uploads.reduce((sum, item) => sum + item.sizeBytes, 0) };
}

/** Removes chosen uploads, checking again that no reachable project uses any of them. */
export async function removeUploads(
  uploadsDir: string,
  recent: readonly KnownProject[],
  ids: readonly string[],
): Promise<UploadsResponse> {
  if (ids.length === 0 || ids.length > 10_000 || !ids.every((id) => UPLOAD_ID.test(id))) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'Choose uploads to remove', 400);
  }
  const chosen = new Set(ids);
  const { uploads } = await listUploads(uploadsDir, recent);
  const targets = uploads.filter((item) => chosen.has(item.id));
  if (targets.some((item) => item.usedBy.length > 0)) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'A project uses one of these uploads. Nothing was removed.',
      409,
    );
  }
  const record = readRecord(uploadsDir);
  let failed = 0;
  for (const { id } of targets) {
    const dir = path.join(uploadsDir, id);
    try {
      const stat = await fsp.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('not a folder');
      for (const item of await fsp.readdir(dir, { withFileTypes: true })) {
        // Only media Kator stored; anything else keeps its folder.
        if (
          !item.isFile() ||
          !Object.hasOwn(SUPPORTED_MEDIA, path.extname(item.name).toLowerCase())
        )
          continue;
        const file = path.join(dir, item.name);
        // Stored read-only, which Windows refuses to delete.
        await fsp.chmod(file, 0o600);
        await fsp.rm(file).catch(async (error: unknown) => {
          await fsp.chmod(file, 0o444).catch(() => {});
          throw error;
        });
      }
      await fsp.rmdir(dir).catch(() => {});
      delete record[id];
    } catch {
      failed += 1;
    }
  }
  writeRecord(uploadsDir, record);
  if (failed > 0) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Some uploads could not be removed because another program is using them. Try again.',
      409,
    );
  }
  return listUploads(uploadsDir, recent);
}
