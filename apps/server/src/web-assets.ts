import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveContainedPath } from './security.js';

/** Same-origin bootstrap route used by the editor in development and production. */
export const LEGACY_CONNECTION_BOOTSTRAP_ROUTE = '/__kator-dev-server/connection.json';
export const CONNECTION_BOOTSTRAP_ROUTE = '/__kator/connection.json';
export const CONNECTION_BOOTSTRAP_ROUTES: ReadonlySet<string> = new Set([
  LEGACY_CONNECTION_BOOTSTRAP_ROUTE,
  CONNECTION_BOOTSTRAP_ROUTE,
]);

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export const WEB_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

function containsIndex(directory: string): boolean {
  try {
    return fs.statSync(path.join(directory, 'index.html')).isFile();
  } catch {
    return false;
  }
}

/**
 * Finds the built React assets (`apps/web/dist`). `KATOR_WEB_ROOT` is used by a packaged runtime
 * or a test harness; otherwise the directory is resolved relative to this module so it works from
 * both `src/` and the staged `apps/server/dist/` layout without relying on the process cwd.
 */
export function resolveWebAssetsRoot(
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly moduleUrl?: string;
  } = {},
): string | null {
  const env = options.env ?? process.env;
  const configured = env['KATOR_WEB_ROOT']?.trim();
  if (configured) {
    const directory = path.resolve(configured);
    if (!containsIndex(directory)) {
      throw new Error(`KATOR_WEB_ROOT does not contain index.html: ${directory}`);
    }
    return directory;
  }
  const moduleUrl = options.moduleUrl ?? import.meta.url;
  const candidate = path.resolve(path.dirname(fileURLToPath(moduleUrl)), '../../web/dist');
  return containsIndex(candidate) ? candidate : null;
}

function writeStaticError(
  res: ServerResponse,
  statusCode: number,
  message: string,
  method: string,
): void {
  const body = `${message}\n`;
  res.writeHead(statusCode, {
    ...WEB_SECURITY_HEADERS,
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
  });
  if (method === 'HEAD') res.end();
  else res.end(body);
}

/**
 * Serves a built file from `webRoot`. Returns false only when this is not a static GET/HEAD or the
 * path belongs to the authenticated API/health namespace. Paths are contained with symlink-aware
 * resolution and never expose files outside the build output.
 */
export function tryServeWebAsset(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
): boolean {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') return false;

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://kator.invalid').pathname);
  } catch {
    writeStaticError(res, 400, 'Bad request', method);
    return true;
  }
  if (
    pathname === '/health' ||
    pathname.startsWith('/api/') ||
    CONNECTION_BOOTSTRAP_ROUTES.has(pathname)
  ) {
    return false;
  }
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (!relativePath || relativePath.endsWith('/') || relativePath.includes('\0')) {
    writeStaticError(res, 404, 'Not found', method);
    return true;
  }

  let filePath: string;
  try {
    filePath = resolveContainedPath(webRoot, relativePath);
  } catch {
    writeStaticError(res, 404, 'Not found', method);
    return true;
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('Not a file');
  } catch {
    writeStaticError(res, 404, 'Not found', method);
    return true;
  }

  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension] ?? 'application/octet-stream';
  const cacheControl =
    extension === '.html'
      ? 'no-store'
      : relativePath.startsWith('assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache';
  res.writeHead(200, {
    ...WEB_SECURITY_HEADERS,
    'content-type': contentType,
    'content-length': String(stat.size),
    'cache-control': cacheControl,
  });
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}
