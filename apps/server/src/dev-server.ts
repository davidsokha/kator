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

const SUPPORTED_MEDIA: Record<string, { kind: 'video' | 'audio' | 'image'; codec: string }> = {
  '.mp4': { kind: 'video', codec: 'h264' },
  '.webm': { kind: 'video', codec: 'vp9' },
  '.mov': { kind: 'video', codec: 'prores' },
  '.mp3': { kind: 'audio', codec: 'mp3' },
  '.wav': { kind: 'audio', codec: 'pcm' },
  '.m4a': { kind: 'audio', codec: 'aac' },
  '.jpg': { kind: 'image', codec: 'jpeg' },
  '.jpeg': { kind: 'image', codec: 'jpeg' },
  '.png': { kind: 'image', codec: 'png' },
  '.webp': { kind: 'image', codec: 'webp' },
};

type AssetRecord = ProjectMetadata['assets'][number];

function formatClipLabel(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/"/g, '&quot;');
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
      const stat = fs.statSync(filePath);
      const durationSec = mediaInfo.kind === 'image' ? 3 : 10;
      const digest = crypto
        .createHash('sha256')
        .update(`${filePath}:${stat.size}:${stat.mtimeMs}`)
        .digest('hex');

      const record: AssetRecord = {
        assetId: `asset-${String(index + 1).padStart(2, '0')}`,
        aliasPath: `assets/originals/${entry.name}`,
        locator: filePath,
        sha256: digest,
        duration: createRationalTime(String(durationSec * 24), 24, 1),
        codec: mediaInfo.codec,
        width: 1920,
        height: 1080,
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
    const durSec = Math.round(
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
    const durSec = Math.round(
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
          available: true,
          inputTokens: 140,
          outputTokens: 78,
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

  return { root, projectManager, sessionManager, projectId };
}

async function main() {
  const port = Number(process.env.KATOR_DEV_SERVER_PORT ?? '4173');
  const token = process.env.KATOR_DEV_TOKEN?.trim() || createLoopbackCapabilityToken();
  const { root, projectManager, sessionManager, projectId } = buildDevWorkspace();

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
