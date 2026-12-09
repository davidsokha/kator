import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { isAllowedDevRequest } from './src/dev-request-guard.js';

const MEDIA_EXT_INFO: Record<string, { kind: 'video' | 'audio' | 'image'; mime: string }> = {
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.png': { kind: 'image', mime: 'image/png' },
  '.webp': { kind: 'image', mime: 'image/webp' },
};

/**
 * The server connection comes from the file `kator` writes (`KATOR_CONNECTION_FILE`), read on
 * each request so a server restart is picked up, or else from the dev-server variables.
 */
function readServerConnection(): {
  serverUrl?: string | undefined;
  projectId?: string | undefined;
  token?: string | undefined;
} {
  const connectionFile = process.env.KATOR_CONNECTION_FILE?.trim();
  if (connectionFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(connectionFile, 'utf8')) as Record<string, unknown>;
      const text = (value: unknown) =>
        typeof value === 'string' && value.trim() ? value.trim() : undefined;
      return {
        serverUrl: text(parsed['serverUrl']),
        projectId: text(parsed['projectId']),
        token: text(parsed['token']),
      };
    } catch {
      return {};
    }
  }
  return {
    serverUrl: process.env.KATOR_DEV_SERVER_URL?.trim(),
    projectId: process.env.KATOR_DEV_PROJECT_ID?.trim(),
    token: process.env.KATOR_DEV_TOKEN?.trim(),
  };
}

/** Thumbnail height for media cards and still clips: sharp at 2x without decoding originals. */
const THUMB_HEIGHT = 270;
/** Filmstrip tile height: sharp at 2x for the default video row, and still small to decode. */
const FILMSTRIP_HEIGHT = 160;
const FILMSTRIP_MAX_FRAMES = 60;

function devLocalMediaPlugin(): Plugin {
  return {
    name: 'kator-dev-local-media',
    apply: 'serve',
    configureServer(server) {
      const configuredDir = process.env.KATOR_DEV_MEDIA_DIR?.trim();
      // The media routes need a media folder; the connection route works without one.
      const rootDir = configuredDir ? path.resolve(configuredDir) : '';
      const thumbCache = new Map<string, Buffer>();

      function resolveSafeMediaFile(rawEncodedName: string): {
        errorStatus?: number;
        errorMessage?: string;
        resolved?: string;
        info?: { kind: 'video' | 'audio' | 'image'; mime: string };
      } {
        let filename = '';
        try {
          filename = decodeURIComponent(rawEncodedName);
        } catch {
          return { errorStatus: 400, errorMessage: 'Bad filename' };
        }

        if (
          !filename ||
          filename.includes('/') ||
          filename.includes('\\') ||
          filename.includes('..') ||
          filename.includes('\0')
        ) {
          return { errorStatus: 400, errorMessage: 'Invalid filename' };
        }

        const resolved = path.resolve(rootDir, filename);
        if (!resolved.startsWith(rootDir + path.sep)) {
          return { errorStatus: 403, errorMessage: 'Forbidden' };
        }

        const ext = path.extname(filename).toLowerCase();
        const info = MEDIA_EXT_INFO[ext];
        if (!info) {
          return { errorStatus: 404, errorMessage: 'Unsupported media type' };
        }

        return { resolved, info };
      }

      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' || !req.url) {
          next();
          return;
        }

        const requestUrl = req.url.split('?')[0] ?? '';
        if (!requestUrl.startsWith('/__kator-dev-')) {
          next();
          return;
        }
        // The port Vite actually bound, which differs from the configured one after a fallback.
        const address = server.httpServer?.address();
        const port =
          address && typeof address === 'object'
            ? address.port
            : (server.config.server.port ?? 5173);
        if (
          !isAllowedDevRequest(
            {
              host: req.headers.host,
              origin: req.headers.origin,
              'sec-fetch-site': req.headers['sec-fetch-site'] as string | undefined,
            },
            port,
          )
        ) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }

        if (requestUrl === '/__kator-dev-server/connection.json') {
          const { serverUrl, projectId, token } = readServerConnection();
          if (!serverUrl || !projectId || !token) {
            res.statusCode = 404;
            res.end('Dev server connection not configured');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify({ serverUrl, projectId, token }));
          return;
        }

        if (!rootDir) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        if (requestUrl === '/__kator-dev-media/manifest.json') {
          try {
            const entries = fs.readdirSync(rootDir, { withFileTypes: true });
            const items = entries
              .filter((entry) => entry.isFile())
              .map((entry) => {
                const ext = path.extname(entry.name).toLowerCase();
                const info = MEDIA_EXT_INFO[ext];
                if (!info) return null;
                const stat = fs.statSync(path.join(rootDir, entry.name));
                const encoded = encodeURIComponent(entry.name);
                const url = `/__kator-dev-media/files/${encoded}`;
                // Small JPEGs for cards and the timeline; photos are never shown at full size there.
                const thumbnailUrl =
                  info.kind === 'audio' ? undefined : `/__kator-dev-media/thumbs/${encoded}.jpg`;
                const filmstripUrl =
                  info.kind === 'video' ? `/__kator-dev-media/filmstrip/${encoded}.jpg` : undefined;
                return {
                  name: entry.name,
                  kind: info.kind,
                  url,
                  ...(thumbnailUrl ? { thumbnailUrl } : {}),
                  ...(filmstripUrl ? { filmstripUrl } : {}),
                  sizeBytes: stat.size,
                };
              })
              .filter((item): item is NonNullable<typeof item> => item !== null)
              .sort((a, b) => a.name.localeCompare(b.name));

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ items }));
          } catch {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ items: [] }));
          }
          return;
        }

        const thumbsPrefix = '/__kator-dev-media/thumbs/';
        const filmstripPrefix = '/__kator-dev-media/filmstrip/';
        const isThumb = requestUrl.startsWith(thumbsPrefix);
        const isFilmstrip = requestUrl.startsWith(filmstripPrefix);
        if ((isThumb || isFilmstrip) && requestUrl.endsWith('.jpg')) {
          const prefix = isThumb ? thumbsPrefix : filmstripPrefix;
          const encodedName = requestUrl.slice(prefix.length, -'.jpg'.length);
          const check = resolveSafeMediaFile(encodedName);
          if (check.errorStatus || !check.resolved || !check.info || check.info.kind === 'audio') {
            res.statusCode = check.errorStatus ?? 404;
            res.end(check.errorMessage ?? 'Not found');
            return;
          }
          const resolved = check.resolved;
          const frames = Number(new URL(req.url, 'http://dev.invalid').searchParams.get('frames'));
          if (
            isFilmstrip &&
            (check.info.kind !== 'video' ||
              !Number.isInteger(frames) ||
              frames < 1 ||
              frames > FILMSTRIP_MAX_FRAMES)
          ) {
            res.statusCode = 400;
            res.end('Invalid filmstrip request');
            return;
          }
          const sendJpeg = (jpeg: Buffer) => {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'image/jpeg');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            res.setHeader('Content-Length', String(jpeg.length));
            res.end(jpeg);
          };
          const cacheKey = `${isThumb ? 'thumb' : `strip${String(frames)}`}:${resolved}`;
          const cached = thumbCache.get(cacheKey);
          if (cached) {
            sendJpeg(cached);
            return;
          }
          const fail = () => {
            res.statusCode = 404;
            res.end('Thumbnail unavailable');
          };
          const render = (args: string[], timeout: number) =>
            execFile(
              'ffmpeg',
              [
                '-v',
                'error',
                ...args,
                '-q:v',
                '5',
                '-f',
                'image2pipe',
                '-vcodec',
                'mjpeg',
                'pipe:1',
              ],
              { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, timeout },
              (err, stdout) => {
                if (err || !Buffer.isBuffer(stdout) || stdout.length === 0) {
                  fail();
                  return;
                }
                thumbCache.set(cacheKey, stdout);
                sendJpeg(stdout);
              },
            );

          if (isThumb) {
            const seek = check.info.kind === 'video' ? ['-ss', '0.5'] : [];
            render(
              [
                ...seek,
                '-i',
                resolved,
                '-frames:v',
                '1',
                '-vf',
                `scale=-2:${String(THUMB_HEIGHT)}`,
              ],
              5000,
            );
            return;
          }
          // One sprite of `frames` evenly spaced frames side by side; the timeline picks tiles by time.
          execFile(
            'ffprobe',
            ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', resolved],
            { timeout: 5000 },
            (err, stdout) => {
              const duration = Number(String(stdout).trim());
              if (err || !Number.isFinite(duration) || duration <= 0) {
                fail();
                return;
              }
              render(
                [
                  '-an',
                  '-sn',
                  '-i',
                  resolved,
                  '-vf',
                  `fps=${String(frames)}/${duration.toFixed(3)},scale=-2:${String(FILMSTRIP_HEIGHT)},tile=${String(frames)}x1`,
                  '-frames:v',
                  '1',
                ],
                30000,
              );
            },
          );
          return;
        }

        const filesPrefix = '/__kator-dev-media/files/';
        if (!requestUrl.startsWith(filesPrefix)) {
          next();
          return;
        }

        const check = resolveSafeMediaFile(requestUrl.slice(filesPrefix.length));
        if (check.errorStatus || !check.resolved || !check.info) {
          res.statusCode = check.errorStatus ?? 404;
          res.end(check.errorMessage ?? 'Not found');
          return;
        }

        const resolved = check.resolved;
        const info = check.info;

        let stat: fs.Stats;
        try {
          stat = fs.statSync(resolved);
          if (!stat.isFile()) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
        } catch {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        const totalSize = stat.size;
        res.setHeader('Content-Type', info.mime);
        res.setHeader('Accept-Ranges', 'bytes');

        const rangeHeader = req.headers.range;
        if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
          if (!match) {
            res.statusCode = 416;
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.end();
            return;
          }
          const startStr = match[1] ?? '';
          const endStr = match[2] ?? '';
          let start = startStr ? Number.parseInt(startStr, 10) : 0;
          let end = endStr ? Number.parseInt(endStr, 10) : totalSize - 1;
          if (!startStr && endStr) {
            const suffixLength = Number.parseInt(endStr, 10);
            start = Math.max(0, totalSize - suffixLength);
            end = totalSize - 1;
          }
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            start < 0 ||
            start >= totalSize ||
            end < start
          ) {
            res.statusCode = 416;
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.end();
            return;
          }
          end = Math.min(end, totalSize - 1);
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(resolved, { start, end }).pipe(res);
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Length', String(totalSize));
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devLocalMediaPlugin()],
  resolve: {
    conditions: ['development'],
    dedupe: ['react', 'react-dom'],
  },
  server: {
    host: '127.0.0.1',
  },
});
