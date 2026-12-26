import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectMetadata } from '@kator/contracts';
import { derivableMediaType, type MediaGrantSigner } from './media-access.js';
import { AudioSelectionError } from './audio-selection.js';
import { withSharedMediaJobSlot, type MediaJobKind } from './media-job-slot.js';
import { audioKeySuffix, audioMapArg, type PlaybackAudio } from './playback-audio.js';
import { resolveRuntimeTool } from './runtime-tools.js';

/**
 * Shared by the routes that describe an asset's sound (waveform peaks, beats). Access uses the same
 * per-asset grant as the media route; results are cached in memory for the life of the process and
 * never written to disk.
 */

const MAX_CACHE_ENTRIES = 64;
const DECODE_TIMEOUT_MS = 120_000;

type Asset = ProjectMetadata['assets'][number];

/** A reason, safe to send to the client, why the sound was not analysed. */
export class AudioAnalysisRefusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/**
 * Streams the sound an asset plays as 16-bit little-endian mono. Resolves to false when the file
 * has no sound.
 */
export function decodeMonoPcm(input: {
  readonly locator: string;
  readonly audio: PlaybackAudio;
  readonly sampleRate: number;
  readonly onChunk: (chunk: Buffer) => void;
}): Promise<boolean> {
  const { locator, audio, sampleRate, onChunk } = input;
  return new Promise<boolean>((resolve, reject) => {
    // Arguments only, no shell; the locator is an absolute path to a registered asset.
    const child = spawn(
      resolveRuntimeTool('ffmpeg'),
      [
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file',
        '-i',
        locator,
        '-vn',
        '-sn',
        '-dn',
        // This is the audio the asset plays: the chosen stream when one is recorded or
        // unambiguous, otherwise FFmpeg's first audio stream as before.
        '-map',
        audioMapArg(audio) ?? '0:a:0?',
        ...(audio.kind === 'stream' && audio.delayMs
          ? ['-af', `aresample=${String(sampleRate)}:async=1:first_pts=0`]
          : []),
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        's16le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const timer = setTimeout(() => child.kill('SIGKILL'), DECODE_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => onChunk(chunk));
    // ffmpeg's error text is only checked for the no-audio case below; it is never logged.
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      // `0:a:0?` maps nothing when the file has no audio track, which ffmpeg reports as an empty
      // output. That is a real answer (no sound), not a failure.
      if (code !== 0 && stderr.includes('does not contain any stream')) {
        resolve(false);
        return;
      }
      if (code !== 0) {
        reject(new Error('ffmpeg could not decode the audio'));
        return;
      }
      resolve(true);
    });
  });
}

function reject(res: ServerResponse, status: number, code: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify({ error: code }));
}

export interface AudioAnalysisRequest {
  readonly url: URL;
  readonly metadata: ProjectMetadata;
  readonly projectId: string;
  readonly assetId: string;
  readonly signer: MediaGrantSigner;
  /**
   * Resolves the audio stream the asset plays (ADR-M1-02). Omitted, the first audio stream is
   * used as before.
   */
  readonly resolveAudio?: (asset: ProjectMetadata['assets'][number]) => Promise<PlaybackAudio>;
}

/** Whether FFmpeg can read a sound from this kind of file. */
function isDecodable(asset: Asset): boolean {
  // A Matroska original has no served media type (it is never given to a media element) but
  // does have a waveform, read through FFmpeg like the others.
  const type = derivableMediaType(asset);
  return type !== undefined && (type.startsWith('audio/') || type.startsWith('video/'));
}

export interface AudioAnalysis<T> {
  /** The result for a registered asset. Throws an `AudioAnalysisRefusal` when it has none. */
  readonly get: (asset: Asset, resolveAudio?: AudioAnalysisRequest['resolveAudio']) => Promise<T>;
  /** A GET route that serves the same result as JSON behind the asset's grant. */
  readonly serve: (req: IncomingMessage, res: ServerResponse, input: AudioAnalysisRequest) => void;
}

/** Runs `analyse` once per file and audio choice. */
export function createAudioAnalysis<T>(
  kind: MediaJobKind,
  analyse: (asset: Asset, audio: PlaybackAudio) => Promise<T>,
): AudioAnalysis<T> {
  const cache = new Map<string, T>();
  const inflight = new Map<string, Promise<T>>();

  const get: AudioAnalysis<T>['get'] = async (asset, resolveAudio) => {
    if (!isDecodable(asset)) throw new AudioAnalysisRefusal(404, 'NOT_FOUND');
    let fileKey: string;
    try {
      const stat = fs.statSync(asset.locator);
      if (!stat.isFile()) throw new Error('not a regular file');
      fileKey = `${asset.locator}\0${String(stat.size)}\0${String(stat.mtimeMs)}`;
    } catch {
      throw new AudioAnalysisRefusal(404, 'MEDIA_UNAVAILABLE');
    }
    const audio: PlaybackAudio = resolveAudio ? await resolveAudio(asset) : { kind: 'legacy' };
    // A different audio choice is a different waveform, so it is part of the key.
    const key = `${fileKey}${audioKeySuffix(audio)}`;
    const cached = cache.get(key);
    if (cached) return cached;
    let pending = inflight.get(key);
    if (!pending) {
      pending = withSharedMediaJobSlot(() => analyse(asset, audio), { kind })
        .then((result) => {
          if (cache.size >= MAX_CACHE_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
          cache.set(key, result);
          return result;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    return pending;
  };

  const serve: AudioAnalysis<T>['serve'] = (req, res, input) => {
    if (req.method !== 'GET') {
      reject(res, 405, 'METHOD_NOT_ALLOWED');
      return;
    }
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
    if (!asset) {
      reject(res, 404, 'NOT_FOUND');
      return;
    }
    void get(asset, input.resolveAudio).then(
      (result) => {
        if (res.destroyed) return;
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        });
        res.end(JSON.stringify(result));
      },
      (error: unknown) => {
        if (res.headersSent || res.destroyed) return;
        if (error instanceof AudioSelectionError) {
          reject(res, 409, error.code);
        } else if (error instanceof AudioAnalysisRefusal) {
          reject(res, error.status, error.code);
        } else {
          reject(res, 422, 'AUDIO_UNREADABLE');
        }
      },
    );
  };

  return { get, serve };
}
