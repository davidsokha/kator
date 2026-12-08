import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { createRationalTime } from '@kator/core';
import {
  ProjectManager,
  ServerOperationError,
  SessionManager,
  createDefaultServerConfig,
  createLoopbackCapabilityToken,
  sha256Hex,
  startLocalServer,
  type ProviderAdapter,
  type ProviderTurnContext,
  type ProviderTurnResult,
} from './index.js';

const SUPPORTED_MEDIA: Record<string, { kind: 'video' | 'audio' | 'image' }> = {
  '.mp4': { kind: 'video' },
  '.webm': { kind: 'video' },
  '.mov': { kind: 'video' },
  '.mp3': { kind: 'audio' },
  '.wav': { kind: 'audio' },
  '.m4a': { kind: 'audio' },
  '.jpg': { kind: 'image' },
  '.jpeg': { kind: 'image' },
  '.png': { kind: 'image' },
  '.webp': { kind: 'image' },
};

type AssetRecord = ProjectMetadata['assets'][number];

function formatClipLabel(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/"/g, '&quot;');
}

// Default length for a still image placed on the timeline. This is an editing default, not a
// property of the file.
const STILL_IMAGE_SECONDS = 3;

interface ProbedMedia {
  readonly duration: AssetRecord['duration'];
  readonly codec: string;
  readonly width: number;
  readonly height: number;
}

/** Hashes the file's contents in chunks, so large originals are not read into memory at once. */
function sha256FileContents(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function parseRate(value: unknown): { numerator: number; denominator: number } | null {
  const match = typeof value === 'string' ? /^(\d+)\/(\d+)$/.exec(value) : null;
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  return numerator > 0 && denominator > 0 ? { numerator, denominator } : null;
}

/**
 * Reads duration, dimensions and codec with ffprobe. Returns null when the file cannot be probed,
 * so the caller skips it instead of inventing metadata.
 */
function probeMedia(filePath: string, kind: 'video' | 'audio' | 'image'): ProbedMedia | null {
  let report: {
    format?: { duration?: string };
    streams?: Array<Record<string, unknown>>;
  };
  try {
    report = JSON.parse(
      execFileSync(
        'ffprobe',
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
        { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] },
      ),
    ) as typeof report;
  } catch {
    return null;
  }
  const streams = report.streams ?? [];
  const visual = streams.find((stream) => stream['codec_type'] === 'video');
  const audio = streams.find((stream) => stream['codec_type'] === 'audio');
  const primary = kind === 'audio' ? audio : visual;
  if (!primary || typeof primary['codec_name'] !== 'string') return null;
  const width = kind === 'audio' ? 0 : Number(primary['width']);
  const height = kind === 'audio' ? 0 : Number(primary['height']);
  if (kind !== 'audio' && !(width > 0 && height > 0)) return null;

  if (kind === 'image') {
    return {
      duration: createRationalTime(String(STILL_IMAGE_SECONDS), 1, 1),
      codec: primary['codec_name'],
      width,
      height,
    };
  }
  const seconds = Number(report.format?.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  // Video durations are whole frames at the stream's own rate; audio is whole milliseconds.
  // Both round down so a clip never claims more than the source holds.
  const rate =
    kind === 'video'
      ? (parseRate(primary['avg_frame_rate']) ?? parseRate(primary['r_frame_rate']))
      : { numerator: 1000, denominator: 1 };
  if (!rate) return null;
  const ticks = Math.floor((seconds * rate.numerator) / rate.denominator);
  if (ticks <= 0) return null;
  return {
    duration: createRationalTime(String(ticks), rate.numerator, rate.denominator),
    codec: primary['codec_name'],
    width,
    height,
  };
}

function buildDevWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dev-server-'));
  const projectDir = path.join(root, 'DevProject.kator');
  const runtimeDir = path.join(root, 'runtime');
  const originalsDir = path.join(root, 'originals');
  fs.mkdirSync(originalsDir, { recursive: true });

  const projectId = process.env.KATOR_DEV_PROJECT_ID?.trim() || 'proj-dev-local';
  const configuredMediaDir = process.env.KATOR_DEV_MEDIA_DIR?.trim();

  const assets: AssetRecord[] = [];
  const videoAssets: AssetRecord[] = [];
  const imageAssets: AssetRecord[] = [];

  let skipped = 0;
  if (configuredMediaDir && fs.existsSync(configuredMediaDir)) {
    const resolvedDir = path.resolve(configuredMediaDir);
    const dirEntries = fs
      .readdirSync(resolvedDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .sort((a, b) => a.name.localeCompare(b.name));

    dirEntries.forEach((entry, index) => {
      const ext = path.extname(entry.name).toLowerCase();
      const mediaInfo = SUPPORTED_MEDIA[ext];
      if (!mediaInfo) return;

      const filePath = path.join(resolvedDir, entry.name);
      const probed = probeMedia(filePath, mediaInfo.kind);
      if (!probed) {
        skipped += 1;
        return;
      }

      const record: AssetRecord = {
        assetId: `asset-${String(index + 1).padStart(2, '0')}`,
        aliasPath: `assets/originals/${entry.name}`,
        locator: filePath,
        sha256: sha256FileContents(filePath),
        duration: probed.duration,
        codec: probed.codec,
        width: probed.width,
        height: probed.height,
        readOnly: true,
      };
      assets.push(record);
      if (mediaInfo.kind === 'video' && videoAssets.length < 4) {
        videoAssets.push(record);
      } else if (mediaInfo.kind === 'image' && imageAssets.length < 2) {
        imageAssets.push(record);
      }
    });
  }

  let fpsNumerator = 24;
  let fpsDenominator = 1;

  if (assets.length === 0) {
    fpsNumerator = 30000;
    fpsDenominator = 1001;
    const clip1Path = path.join(originalsDir, 'clip-01.mp4');
    const clip1Buf = Buffer.from('synthetic-dev-clip-01');
    fs.writeFileSync(clip1Path, clip1Buf);
    fs.chmodSync(clip1Path, 0o444);

    const clip2Path = path.join(originalsDir, 'clip-02.mp4');
    const clip2Buf = Buffer.from('synthetic-dev-clip-02');
    fs.writeFileSync(clip2Path, clip2Buf);
    fs.chmodSync(clip2Path, 0o444);

    const a1: AssetRecord = {
      assetId: 'asset-01',
      aliasPath: 'assets/originals/clip-01.mp4',
      locator: clip1Path,
      sha256: sha256Hex(clip1Buf),
      duration: createRationalTime('150', fpsNumerator, fpsDenominator),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    };
    const a2: AssetRecord = {
      assetId: 'asset-02',
      aliasPath: 'assets/originals/clip-02.mp4',
      locator: clip2Path,
      sha256: sha256Hex(clip2Buf),
      duration: createRationalTime('150', fpsNumerator, fpsDenominator),
      codec: 'h264',
      width: 1920,
      height: 1080,
      readOnly: true,
    };
    assets.push(a1, a2);
    videoAssets.push(a1, a2);
  }

  const timelineClips: string[] = [];
  let cursorSec = 0;
  let clipIndex = 0;

  for (const asset of videoAssets) {
    clipIndex += 1;
    const id = `clip-${String(clipIndex).padStart(2, '0')}`;
    const filename = path.posix.basename(asset.aliasPath);
    const durSec = Math.floor(
      (Number(asset.duration.ticks) * asset.duration.rateDenominator) /
        asset.duration.rateNumerator,
    );
    timelineClips.push(
      `  <video id="${id}" data-label="${formatClipLabel(filename)}" src="${asset.aliasPath}#t=0,${durSec}" at="${cursorSec}"></video>`,
    );
    cursorSec += durSec;
  }

  for (const asset of imageAssets) {
    clipIndex += 1;
    const id = `clip-${String(clipIndex).padStart(2, '0')}`;
    const filename = path.posix.basename(asset.aliasPath);
    const durSec = Math.floor(
      (Number(asset.duration.ticks) * asset.duration.rateDenominator) /
        asset.duration.rateNumerator,
    );
    timelineClips.push(
      `  <img id="${id}" data-label="${formatClipLabel(filename)}" src="${asset.aliasPath}#t=0,${durSec}" at="${cursorSec}">`,
    );
    cursorSec += durSec;
  }

  const locks = clipIndex >= 2 ? [{ clipId: 'clip-02', property: 'trim' as const }] : [];

  const metadata: ProjectMetadata = {
    schemaVersion: 1,
    projectId,
    name: configuredMediaDir ? 'Local Media Test' : 'Phase 0 Dev Project',
    defaultTimebase: { rateNumerator: fpsNumerator, rateDenominator: fpsDenominator },
    activeRevision: 'rev-0001',
    locks,
    assets,
  };

  const initialHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1920, height=1080">
</head>
<body>
<section id="v1">
${timelineClips.join('\n')}
</section>
<section id="a1">
</section>
</body>
</html>
`;

  const projectManager = ProjectManager.initialize({
    projectDir,
    runtimeDir,
    metadata,
    initialFilmHtml: initialHtml,
  });

  const resumableMockAdapter: ProviderAdapter = (() => {
    const sleepAbortable = (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(
            new ServerOperationError('SESSION_CANCELLED', 'Session cancelled by request', 499),
          );
          return;
        }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(
            new ServerOperationError('SESSION_CANCELLED', 'Mock turn aborted in-progress', 499),
          );
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });

    const executePacedTurn = async (ctx: ProviderTurnContext): Promise<ProviderTurnResult> => {
      const startMs = Date.now();
      const assertActive = () => {
        if (ctx.signal.aborted) {
          throw new ServerOperationError('SESSION_CANCELLED', 'Session cancelled by request', 499);
        }
      };

      assertActive();
      ctx.emitEvent('assistant.delta', {
        text: `Reading active project revision (${ctx.baseRevision}) and track locks...`,
      });
      await ctx.callTool('get_project_summary', {});

      await sleepAbortable(380, ctx.signal);
      ctx.emitEvent('assistant.delta', {
        text: 'Scanning timeline clips and checking editable ranges...',
      });
      await ctx.callTool('find_shots', {});

      await sleepAbortable(420, ctx.signal);
      const allowed = await ctx.requestPermission(
        'propose_revision',
        'Stage proposed timeline edit against current base revision',
        'propose',
      );
      if (!allowed) {
        throw new ServerOperationError(
          'PERMISSION_DENIED',
          'User denied permission to stage proposal',
          403,
        );
      }

      const promptLower = ctx.prompt.toLowerCase();
      let trimOutTicks = fpsNumerator === 24 ? '144' : '90';
      let targetSec = fpsNumerator === 24 ? 6 : 3;
      if (fpsNumerator === 24) {
        if (/\b(reel|short|3s|3 sec|quick)\b/.test(promptLower)) {
          trimOutTicks = '72';
          targetSec = 3;
        } else if (/\b(5s|5 sec|tight)\b/.test(promptLower)) {
          trimOutTicks = '120';
          targetSec = 5;
        }
      }

      const commands: readonly EditCommand[] = [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', fpsNumerator, fpsDenominator),
          sourceOut: createRationalTime(trimOutTicks, fpsNumerator, fpsDenominator),
        },
      ];

      ctx.emitEvent('assistant.delta', {
        text: `Staging trim on clip-01 (0s → ${String(targetSec)}s) against ${ctx.baseRevision}...`,
      });
      await sleepAbortable(420, ctx.signal);

      const staged = (await ctx.callTool('propose_revision', {
        baseRevision: ctx.baseRevision,
        summary: `Trim clip-01 to ${String(targetSec)}s (${ctx.prompt.trim() || 'chat edit'})`,
        requestId: `mock-${ctx.sessionId}-${String(Date.now())}`,
        commands,
      })) as ProposalRecord;

      return {
        threadId: ctx.threadId,
        message: `Staged trim on clip-01 to ${String(targetSec)}s (${staged.proposalId}). Review the diff below or in the Review tab to approve.`,
        stagedProposal: staged,
        providerResumable: true,
        providerSessionRef: `mock-ref-${ctx.threadId}`,
        usage: {
          // The mock provider makes no model call, so it has no real usage to report.
          available: false,
          inputTokens: null,
          outputTokens: null,
          estimatedCostUsd: null,
          latencyMs: Date.now() - startMs,
        },
        exitCode: 0,
      };
    };

    return {
      kind: 'mock',
      supportsNativeResume: true,
      runTurn: executePacedTurn,
      resumeTurn: executePacedTurn,
    };
  })();

  const sessionManager = new SessionManager(projectManager, {
    adapters: [resumableMockAdapter],
    autoApprovePermissions: true,
    policy: { allowLiveExecution: false },
  });

  return { root, projectManager, sessionManager, projectId, skipped };
}

async function main() {
  const port = Number(process.env.KATOR_DEV_SERVER_PORT ?? '4173');
  const token = process.env.KATOR_DEV_TOKEN?.trim() || createLoopbackCapabilityToken();
  const { root, projectManager, sessionManager, projectId, skipped } = buildDevWorkspace();
  if (skipped > 0) {
    process.stderr.write(
      `Skipped ${String(skipped)} media file(s) that ffprobe could not read; no metadata was invented for them.\n`,
    );
  }

  const handle = await startLocalServer(createDefaultServerConfig(port, token, [port, 5173]), {
    projectManager,
    sessionManager,
  });

  process.stdout.write(
    `Kator dev server listening on ${handle.url} (projectId=${projectId}, assets=${projectManager.readState().metadata.assets.length})\n`,
  );

  const shutdown = () => {
    void handle.close().finally(() => {
      try {
        fs.rmSync(root, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failure on exit.
      }
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((err: unknown) => {
  process.stderr.write(`Failed to start Kator dev server: ${String(err)}\n`);
  process.exit(1);
});
