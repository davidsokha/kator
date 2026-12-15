import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectMetadata } from '@kator/contracts';

/**
 * Read-only preview access to a project's registered originals.
 *
 * Media elements (`<video src>`, `<img src>`) cannot send the bearer capability token, so the
 * server issues short-lived grants: an authorized client asks for a URL per asset, and the media
 * route accepts only a valid, unexpired grant for that exact project and asset. The signing key is
 * random per server process, so grants do not survive a restart. Only files registered as project
 * assets are served, read-only, with a media type from a fixed allowlist.
 */

export const MEDIA_GRANT_TTL_SECONDS = 8 * 60 * 60;

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Matches `/api/projects/<projectId>/media/<assetId>` with URL-safe identifiers. */
export const MEDIA_ROUTE =
  /^\/api\/projects\/([A-Za-z0-9._-]{1,128})\/media\/([A-Za-z0-9._-]{1,128})$/;

export function mediaTypeForPath(filePath: string): string | undefined {
  return MEDIA_TYPES[path.extname(filePath).toLowerCase()];
}

/**
 * The media type of an asset for routes that only read it through FFmpeg (stream inventory,
 * extracted audio, thumbnails, waveform). A Matroska original qualifies here, but it has no entry
 * in the served-type table above on purpose: `serveProjectMedia` never sends its bytes to a media
 * element (ADR-M1-02), so it is previewed through the proxy.
 */
export function derivableMediaType(asset: {
  readonly aliasPath: string;
  readonly locator: string;
  readonly container?: string | undefined;
}): string | undefined {
  if (asset.container === 'matroska') return 'video/x-matroska';
  return mediaTypeForPath(asset.aliasPath) ?? mediaTypeForPath(asset.locator);
}

export class MediaGrantSigner {
  readonly #key: Buffer;

  constructor(key: Buffer = randomBytes(32)) {
    this.#key = key;
  }

  #sign(projectId: string, assetId: string, expiresAt: number): string {
    return createHmac('sha256', this.#key)
      .update(`kator-media-v1\0${projectId}\0${assetId}\0${String(expiresAt)}`)
      .digest('base64url');
  }

  issue(
    projectId: string,
    assetId: string,
    nowSeconds = Math.floor(Date.now() / 1000),
  ): { grant: string; expiresAt: number } {
    const expiresAt = nowSeconds + MEDIA_GRANT_TTL_SECONDS;
    return {
      grant: `${String(expiresAt)}.${this.#sign(projectId, assetId, expiresAt)}`,
      expiresAt,
    };
  }

  verify(
    grant: string | null,
    projectId: string,
    assetId: string,
    nowSeconds = Math.floor(Date.now() / 1000),
  ): boolean {
    const match = grant ? /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(grant) : null;
    if (!match?.[1] || !match[2]) return false;
    const expiresAt = Number(match[1]);
    if (expiresAt <= nowSeconds || expiresAt > nowSeconds + MEDIA_GRANT_TTL_SECONDS) return false;
    const expected = Buffer.from(this.#sign(projectId, assetId, expiresAt));
    const actual = Buffer.from(match[2]);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}

export type ByteRange = { readonly start: number; readonly end: number };

/**
 * Parses a single `bytes=` range against a file size. Returns `null` when no range applies (serve
 * the whole file) and `'unsatisfiable'` for malformed, multi-part or out-of-bounds ranges.
 */
export function parseByteRange(
  header: string | undefined,
  size: number,
): ByteRange | null | 'unsatisfiable' {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '') || size === 0) return 'unsatisfiable';
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (!Number.isSafeInteger(start) || start >= size || end < start) return 'unsatisfiable';
  return { start, end };
}

function reject(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

/**
 * Serves one registered asset for preview. The caller has already checked the Host and Origin
 * headers; this checks the grant, refuses cross-site requests and streams the file read-only.
 */
export function serveProjectMedia(
  req: IncomingMessage,
  res: ServerResponse,
  input: {
    readonly url: URL;
    readonly metadata: ProjectMetadata;
    readonly projectId: string;
    readonly assetId: string;
    readonly signer: MediaGrantSigner;
  },
): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    reject(res, 405, 'METHOD_NOT_ALLOWED');
    return;
  }
  // Browsers mark requests from other websites; only the Kator workspace (same site) may embed.
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    reject(res, 403, 'FORBIDDEN_ORIGIN');
    return;
  }
  const { metadata, projectId, assetId } = input;
  if (
    projectId !== metadata.projectId ||
    !input.signer.verify(input.url.searchParams.get('grant'), projectId, assetId)
  ) {
    reject(res, 401, 'UNAUTHORIZED');
    return;
  }
  const asset = metadata.assets.find((item) => item.assetId === assetId);
  const contentType = asset
    ? (mediaTypeForPath(asset.aliasPath) ?? mediaTypeForPath(asset.locator))
    : undefined;
  if (!asset || !contentType) {
    reject(res, 404, 'NOT_FOUND');
    return;
  }

  let fd: number;
  try {
    fd = fs.openSync(asset.locator, fs.constants.O_RDONLY);
  } catch {
    reject(res, 404, 'MEDIA_UNAVAILABLE');
    return;
  }
  let size: number;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a regular file');
    size = stat.size;
  } catch {
    fs.closeSync(fd);
    reject(res, 404, 'MEDIA_UNAVAILABLE');
    return;
  }

  const headers: Record<string, string> = {
    'content-type': contentType,
    'accept-ranges': 'bytes',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    // For IP-address hosts the browser treats each port as its own site, so `same-site` would
    // block the workspace (127.0.0.1:5173) from embedding media served from 127.0.0.1:4173.
    // Access is enforced by the per-asset grant and the cross-site refusal above instead.
    'cross-origin-resource-policy': 'cross-origin',
  };
  const range = parseByteRange(
    typeof req.headers.range === 'string' ? req.headers.range : undefined,
    size,
  );
  if (range === 'unsatisfiable') {
    fs.closeSync(fd);
    res.writeHead(416, { ...headers, 'content-range': `bytes */${String(size)}` });
    res.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'content-length': String(size === 0 ? 0 : end - start + 1),
    ...(range ? { 'content-range': `bytes ${String(start)}-${String(end)}/${String(size)}` } : {}),
  });
  if (req.method === 'HEAD' || size === 0) {
    fs.closeSync(fd);
    res.end();
    return;
  }
  const stream = fs.createReadStream('', { fd, start, end, autoClose: true });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
