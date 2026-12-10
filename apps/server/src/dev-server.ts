import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EditCommand, ProjectMetadata, ProposalRecord } from '@kator/contracts';
import { createRationalTime, rationalTimeToSeconds } from '@kator/core';
import { formatSeconds, planMockTrim, planMockUiCalls } from './dev-mock-plan.js';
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
import {
  buildSyntheticWavBuffer,
  layoutDevTimeline,
  type DevTimelineSource,
} from './dev-timeline.js';
import { formatClipLabel, initialStageFor, scanMediaFolder } from './media-import.js';

type AssetRecord = ProjectMetadata['assets'][number];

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
  const audioAssets: AssetRecord[] = [];

  let skipped = 0;
  let stage = { width: 1920, height: 1080 };
  if (configuredMediaDir && fs.existsSync(configuredMediaDir)) {
    const scan = scanMediaFolder(configuredMediaDir);
    skipped = scan.skipped;
    stage = initialStageFor(scan.assets);
    for (const { kind, record } of scan.assets) {
      assets.push(record);
      if (kind === 'video' && videoAssets.length < 4) {
        videoAssets.push(record);
      } else if (kind === 'image' && imageAssets.length < 2) {
        imageAssets.push(record);
      } else if (kind === 'audio' && audioAssets.length < 2) {
        audioAssets.push(record);
      }
    }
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

  const timelineSources: DevTimelineSource[] = [...videoAssets, ...imageAssets].map(
    (asset, index) => ({
      tag: imageAssets.includes(asset) ? 'img' : 'video',
      id: `clip-${String(index + 1).padStart(2, '0')}`,
      label: formatClipLabel(path.posix.basename(asset.aliasPath)),
      aliasPath: asset.aliasPath,
      duration: asset.duration,
    }),
  );
  const timelineClips = layoutDevTimeline(timelineSources, {
    rateNumerator: fpsNumerator,
    rateDenominator: fpsDenominator,
  });
  const clipIndex = timelineClips.length;

  const visualDurationSeconds = timelineSources.reduce(
    (sum, src) => sum + Math.max(0, rationalTimeToSeconds(src.duration)),
    0,
  );

  if (audioAssets.length === 0) {
    const synthDurationSeconds = Math.max(4, Math.min(12, Math.round(visualDurationSeconds) || 6));
    const synthPath = path.join(originalsDir, 'synth_bed.wav');
    const synthBuf = buildSyntheticWavBuffer(synthDurationSeconds);
    fs.writeFileSync(synthPath, synthBuf);
    fs.chmodSync(synthPath, 0o444);

    const synthAsset: AssetRecord = {
      assetId: 'asset-audio-01',
      aliasPath: 'assets/originals/synth_bed.wav',
      locator: synthPath,
      sha256: sha256Hex(synthBuf),
      duration: createRationalTime(String(synthDurationSeconds * 1000), 1000, 1),
      codec: 'pcm_s16le',
      width: 0,
      height: 0,
      readOnly: true,
    };
    assets.push(synthAsset);
    audioAssets.push(synthAsset);
  }

  const audioSources: DevTimelineSource[] = audioAssets.map((asset, index) => ({
    tag: 'audio',
    id: `clip-a${String(index + 1)}`,
    label: formatClipLabel(path.posix.basename(asset.aliasPath)),
    aliasPath: asset.aliasPath,
    duration: asset.duration,
  }));
  const audioClips = layoutDevTimeline(audioSources, {
    rateNumerator: fpsNumerator,
    rateDenominator: fpsDenominator,
  });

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
<meta name="viewport" content="width=${String(stage.width)}, height=${String(stage.height)}">
</head>
<body>
<section id="v1">
${timelineClips.join('\n')}
</section>
<section id="a1">
${audioClips.join('\n')}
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

      const uiCalls = planMockUiCalls(ctx.prompt);
      if (uiCalls.length > 0) {
        const outcomes: string[] = [];
        for (const call of uiCalls) {
          assertActive();
          const outcome = (await ctx.callTool(call.tool, call.args)) as {
            ok?: boolean;
            error?: { code?: string; message?: string };
          };
          outcomes.push(
            outcome.ok
              ? `${call.tool}: done`
              : `${call.tool}: ${outcome.error?.code ?? 'UNAVAILABLE'} (${outcome.error?.message ?? 'no detail'})`,
          );
        }
        return {
          threadId: ctx.threadId,
          message: `I changed your view only; the project is unchanged. ${outcomes.join('; ')}.`,
          providerResumable: true,
          providerSessionRef: `mock-ref-${ctx.threadId}`,
          usage: {
            available: false,
            inputTokens: null,
            outputTokens: null,
            estimatedCostUsd: null,
            latencyMs: Date.now() - startMs,
          },
          exitCode: 0,
        };
      }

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

      const firstClip = timelineSources[0];
      const plan = firstClip
        ? planMockTrim(
            ctx.prompt,
            firstClip.label,
            rationalTimeToSeconds(firstClip.duration),
            fpsNumerator,
            fpsDenominator,
          )
        : ({ kind: 'explain', message: 'There is no clip to trim yet.' } as const);
      if (plan.kind === 'explain') {
        return {
          threadId: ctx.threadId,
          message: plan.message,
          providerResumable: true,
          providerSessionRef: `mock-ref-${ctx.threadId}`,
          usage: {
            available: false,
            inputTokens: null,
            outputTokens: null,
            estimatedCostUsd: null,
            latencyMs: Date.now() - startMs,
          },
          exitCode: 0,
        };
      }
      const trimOutTicks = String(plan.frames);
      const targetText = formatSeconds(plan.targetSeconds);

      const commands: readonly EditCommand[] = [
        {
          kind: 'trim',
          clipId: 'clip-01',
          sourceIn: createRationalTime('0', fpsNumerator, fpsDenominator),
          sourceOut: createRationalTime(trimOutTicks, fpsNumerator, fpsDenominator),
        },
      ];

      ctx.emitEvent('assistant.delta', {
        text: `Staging trim on clip-01 (0s → ${targetText}) against ${ctx.baseRevision}...`,
      });
      await sleepAbortable(420, ctx.signal);

      const staged = (await ctx.callTool('propose_revision', {
        baseRevision: ctx.baseRevision,
        summary: `Trim clip-01 to ${targetText} (${ctx.prompt.trim() || 'chat edit'})`,
        requestId: `mock-${ctx.sessionId}-${String(Date.now())}`,
        commands,
      })) as ProposalRecord;

      return {
        threadId: ctx.threadId,
        message: `I trimmed "${firstClip?.label ?? 'clip-01'}" to ${targetText}. Accept or reject it below.`,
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

  const originPort = Number(process.env.KATOR_DEV_ORIGIN_PORT ?? '5173');
  const allowedOriginPorts = Array.from(new Set([port, 5173, originPort])).filter(
    (value) => Number.isInteger(value) && value > 0,
  );
  const handle = await startLocalServer(
    createDefaultServerConfig(port, token, allowedOriginPorts),
    {
      projectManager,
      sessionManager,
    },
  );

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
