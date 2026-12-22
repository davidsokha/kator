import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { SUPPORTED_MEDIA } from '@kator/core';
import { ServerOperationError } from './project/project-manager.js';

/** Largest single upload; browser uploads beyond this should use Import media from a folder. */
export const MAX_UPLOAD_BYTES = 32 * 1024 ** 3;
/** Space kept free after an upload so projects, proxies and recovery snapshots still fit. */
export const UPLOAD_FREE_HEADROOM_BYTES = 1024 ** 3;

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * A safe file name for an uploaded copy: the browser's base name with path separators,
 * control and reserved characters removed. Returns null when its type is not importable.
 */
export function uploadFileName(raw: string): string | null {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const ext = path.extname(base).toLowerCase();
  if (!Object.hasOwn(SUPPORTED_MEDIA, ext)) return null;
  let stem = base
    .slice(0, base.length - ext.length)
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  if (!stem || WINDOWS_RESERVED.test(stem)) stem = 'media';
  return stem + ext;
}

function diskFree(dir: string): number | null {
  if (typeof fs.statfsSync !== 'function') return null;
  try {
    const stats = fs.statfsSync(dir);
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null;
  }
}

/** Removes partial uploads a stopped server left behind; only Kator's own `.part` names. */
async function sweepStalePartials(incoming: string): Promise<void> {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of await fsp.readdir(incoming)) {
    if (!/^[0-9a-f]{24}\.part$/.test(name)) continue;
    const file = path.join(incoming, name);
    const stat = await fsp.lstat(file).catch(() => null);
    if (stat?.isFile() && stat.mtimeMs < cutoff)
      await fsp.rm(file, { force: true }).catch(() => {});
  }
}

/**
 * Streams one uploaded file into Kator's own upload store, `<uploadsDir>/<sha256>/<name>`, outside
 * every project and Git worktree. The person's original is never touched; this copy becomes the
 * imported original. The content is hashed while writing, the declared length must match exactly,
 * and identical content is stored once. A partial upload is deleted, never imported.
 */
export async function receiveUpload(
  req: IncomingMessage,
  input: { readonly uploadsDir: string; readonly name: string },
): Promise<string> {
  const name = uploadFileName(input.name);
  if (!name) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'This file type cannot be imported. Use a video, audio or image file.',
      415,
    );
  }
  const declared = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(declared) || declared <= 0) {
    throw new ServerOperationError('UNSUPPORTED_MUTATION', 'The upload has no length.', 411);
  }
  if (declared > MAX_UPLOAD_BYTES) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'This file is too large to upload. Use Import media to add it from a folder.',
      413,
    );
  }
  const incoming = path.join(input.uploadsDir, '.incoming');
  await fsp.mkdir(incoming, { recursive: true, mode: 0o700 });
  await sweepStalePartials(incoming);
  const free = diskFree(incoming);
  if (free !== null && free < declared + UPLOAD_FREE_HEADROOM_BYTES) {
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'Not enough free disk space for this upload.',
      507,
    );
  }

  const partial = path.join(incoming, `${crypto.randomBytes(12).toString('hex')}.part`);
  const handle = await fsp.open(partial, 'wx', 0o600);
  const hash = crypto.createHash('sha256');
  let received = 0;
  let closed = false;
  try {
    try {
      for await (const chunk of req as AsyncIterable<Buffer>) {
        received += chunk.length;
        if (received > declared) throw new Error('too long');
        hash.update(chunk);
        let pos = 0;
        while (pos < chunk.length) {
          const { bytesWritten } = await handle.write(chunk, pos, chunk.length - pos);
          if (!bytesWritten) throw new Error('write');
          pos += bytesWritten;
        }
      }
    } finally {
      await handle.close();
      closed = true;
    }
    if (received !== declared) throw new Error('short');
  } catch {
    await fsp.rm(partial, { force: true });
    throw new ServerOperationError(
      'UNSUPPORTED_MUTATION',
      'The upload was interrupted. Try again.',
      400,
    );
  } finally {
    if (!closed) await handle.close().catch(() => {});
  }

  const sha256 = hash.digest('hex');
  const dir = path.join(input.uploadsDir, sha256);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  // Identical content is kept once, under whichever name arrived first.
  const existing = (await fsp.readdir(dir, { withFileTypes: true })).find(
    (entry) =>
      entry.isFile() && Object.hasOwn(SUPPORTED_MEDIA, path.extname(entry.name).toLowerCase()),
  );
  if (existing) {
    const kept = path.join(dir, existing.name);
    if ((await fsp.stat(kept)).size === declared) {
      await fsp.rm(partial, { force: true });
      return kept;
    }
  }
  const target = path.join(dir, name);
  try {
    await fsp.rename(partial, target);
  } catch (error) {
    await fsp.rm(partial, { force: true });
    throw error;
  }
  // The stored copy is an original from now on: imported media is never changed.
  await fsp.chmod(target, 0o444).catch(() => {});
  return target;
}
