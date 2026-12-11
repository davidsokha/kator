#!/usr/bin/env node
/**
 * Gate 5 — Executable economy evaluation harness & preflight validator.
 *
 * Modes:
 * - Default (preflight only): validates explicit owner authorization, native
 *   Codex/Claude sign-in profile volumes, model, effort, turn/timeout budgets,
 *   and repetition counts without executing any provider session.
 * - --execute (requires KATOR_LIVE_EVAL_EXECUTE=1, KATOR_LIVE_ECONOMY_CONSENT=1,
 *   KATOR_LIVE_PROVIDER_CONSENT=1, and verified Gate 3 gateway env): generates
 *   blind, neutrally named synthetic evaluation media with deterministic per-rep
 *   permutations, reserves turn budget before provider invocation, executes
 *   bounded native provider sessions, validates visual selection against hidden
 *   ground truth, verifies template rendering & original media hashes, and emits
 *   structured `kator.gate5-eval.v1` evidence.
 * - Programmatic `runEconomyEvaluation(...)`: supports offline verification of
 *   blind fixtures, budget reservation, and failure modes using a mock adapter.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GATE5_EVAL_REPORT_SCHEMA = 'kator.gate5-eval.v1';

export const GATE5_DEFAULT_TIMEOUT_MS = 25_000;
export const GATE5_DEFAULT_MAX_TURNS = 1;
export const GATE5_DEFAULT_REPETITIONS = 3;

const BLIND_PERMUTATIONS = [
  ['blue', 'green', 'red'],
  ['green', 'red', 'blue'],
  ['red', 'green', 'blue'],
  ['blue', 'red', 'green'],
  ['green', 'blue', 'red'],
];

const TARGET_COLOR_ORDER = ['red', 'blue', 'green'];

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function getBlindPermutationForRepetition(repetition) {
  const index = (repetition - 1) % BLIND_PERMUTATIONS.length;
  const colors = BLIND_PERMUTATIONS[index];
  const assetIds = ['asset-01', 'asset-02', 'asset-03'];
  const colorToAsset = new Map(colors.map((color, i) => [color, assetIds[i]]));
  return {
    colors,
    expectedAssetOrder: TARGET_COLOR_ORDER.map((color) => colorToAsset.get(color)),
  };
}

export function parseAuthorizedLiveEvalConfig(env = process.env) {
  if (env['KATOR_LIVE_ECONOMY_CONSENT'] !== '1') {
    throw new Error('Live economy evaluation blocked: KATOR_LIVE_ECONOMY_CONSENT=1 is required.');
  }
  const provider = env['KATOR_LIVE_EVAL_PROVIDER'];
  if (provider !== 'codex' && provider !== 'claude') {
    throw new Error(
      'Live economy evaluation blocked: KATOR_LIVE_EVAL_PROVIDER must be "codex" or "claude".',
    );
  }
  const model = env['KATOR_LIVE_EVAL_MODEL']?.trim();
  const effort = env['KATOR_LIVE_EVAL_EFFORT']?.trim();
  if (!model || !effort) {
    throw new Error(
      'Live economy evaluation blocked: KATOR_LIVE_EVAL_MODEL and KATOR_LIVE_EVAL_EFFORT are required.',
    );
  }
  const maxTurns = Number(env['KATOR_LIVE_EVAL_MAX_TURNS'] ?? String(GATE5_DEFAULT_MAX_TURNS));
  const timeoutMs = Number(env['KATOR_LIVE_EVAL_TIMEOUT_MS'] ?? String(GATE5_DEFAULT_TIMEOUT_MS));
  const repetitions = Number(
    env['KATOR_LIVE_EVAL_REPETITIONS'] ?? String(GATE5_DEFAULT_REPETITIONS),
  );
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 2) {
    throw new Error('Live economy evaluation blocked: KATOR_LIVE_EVAL_MAX_TURNS must be 1..2.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 60_000) {
    throw new Error(
      'Live economy evaluation blocked: KATOR_LIVE_EVAL_TIMEOUT_MS must be 10000..60000.',
    );
  }
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 5) {
    throw new Error('Live economy evaluation blocked: KATOR_LIVE_EVAL_REPETITIONS must be 1..5.');
  }

  const defaultMaxTotalTurns = Math.min(10, maxTurns * repetitions);
  const rawMaxTotalTurns = env['KATOR_LIVE_EVAL_MAX_TOTAL_TURNS'];
  const maxTotalTurns =
    rawMaxTotalTurns === undefined || rawMaxTotalTurns === ''
      ? defaultMaxTotalTurns
      : Number(rawMaxTotalTurns);
  if (!Number.isInteger(maxTotalTurns) || maxTotalTurns < 1 || maxTotalTurns > 10) {
    throw new Error(
      'Live economy evaluation blocked: KATOR_LIVE_EVAL_MAX_TOTAL_TURNS must be 1..10.',
    );
  }

  const rawVolumes = env['KATOR_PROVIDER_PROFILE_VOLUMES'];
  if (!rawVolumes) {
    throw new Error(
      'Live economy evaluation blocked: native sign-in KATOR_PROVIDER_PROFILE_VOLUMES is required (no standalone API keys).',
    );
  }
  let profileVolumes;
  try {
    profileVolumes = JSON.parse(rawVolumes);
  } catch {
    throw new Error(
      'Live economy evaluation blocked: invalid KATOR_PROVIDER_PROFILE_VOLUMES JSON.',
    );
  }
  if (!profileVolumes?.[provider]) {
    throw new Error(
      `Live economy evaluation blocked: missing native sign-in volume for ${provider}.`,
    );
  }

  const outputPath = env['KATOR_LIVE_EVAL_OUTPUT']?.trim() || null;

  return {
    provider,
    model,
    effort,
    maxTurns,
    maxTotalTurns,
    timeoutMs,
    repetitions,
    automaticRetries: 0,
    outputPath,
    profileVolume: profileVolumes[provider],
  };
}

export function assertLiveExecutionAuthorized(env = process.env) {
  if (env['KATOR_LIVE_EVAL_EXECUTE'] !== '1') {
    throw new Error(
      'Live economy execution blocked: KATOR_LIVE_EVAL_EXECUTE=1 is required alongside --execute.',
    );
  }
  if (env['KATOR_LIVE_PROVIDER_CONSENT'] !== '1') {
    throw new Error('Live economy execution blocked: KATOR_LIVE_PROVIDER_CONSENT=1 is required.');
  }
  for (const key of [
    'KATOR_PROVIDER_NETWORK_ID',
    'KATOR_PROVIDER_GATEWAY_IPV4',
    'KATOR_PROVIDER_IMAGE_ID',
  ]) {
    if (!env[key]?.trim()) {
      throw new Error(
        `Live economy execution blocked: Gate 3 restricted gateway variable ${key} is required.`,
      );
    }
  }
}

export const GATE5_EVAL_PROMPT =
  'Inspect all three media clips in this project using find_shots and get_contact_sheet ' +
  '(filenames are neutral, so inspect the contact sheets to see each clip color). ' +
  'Then assemble a rough cut on track v1 in this exact visual order: red clip first, ' +
  'blue clip second, and green clip last. Use assemble_rough_cut with mode "append" and ' +
  'include an editorial_title overlay.';

/**
 * Generates three neutrally named synthetic clips (`clip_01.mp4`..`clip_03.mp4`)
 * with opaque IDs (`asset-01`..`asset-03`) and identical duration/codec/dimensions,
 * returning public metadata (zero color leakage) separately from hidden ground truth.
 */
export function generateBlindEvalMediaFixtures(mediaDir, repetition, createRationalTime) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const { colors, expectedAssetOrder } = getBlindPermutationForRepetition(repetition);

  const publicAssets = [];
  const hashes = {};
  for (let i = 0; i < 3; i += 1) {
    const indexStr = String(i + 1).padStart(2, '0');
    const assetId = `asset-${indexStr}`;
    const filename = `clip_${indexStr}.mp4`;
    const filePath = path.join(mediaDir, filename);
    const color = colors[i];

    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:s=320x180:r=30:d=4`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-t',
        '4',
        filePath,
      ],
      { stdio: 'ignore' },
    );

    const sha256 = sha256File(filePath);
    hashes[assetId] = sha256;
    publicAssets.push({
      assetId,
      aliasPath: `assets/originals/${filename}`,
      locator: filePath,
      sha256,
      duration: createRationalTime('120', 30, 1),
      codec: 'h264',
      width: 320,
      height: 180,
      readOnly: true,
    });
  }

  return {
    assets: publicAssets,
    hiddenGroundTruth: {
      permutation: colors,
      expectedAssetOrder,
      hashes,
    },
  };
}

export function validateGroundTruthRoughCut({
  compositionHtml,
  timebase,
  diagnosticsSummary,
  assets,
  expectedAssetOrder,
  coreModule,
}) {
  const parsed = coreModule.parseFilmComposition(compositionHtml, timebase);
  const v1 = parsed.tracks.find((t) => t.id === 'v1');
  const visualClips = [...(v1?.clips ?? [])]
    .filter((c) => c.tag === 'video')
    .sort((a, b) => coreModule.compareRationalTime(a.at, b.at));

  const templateClip = parsed.tracks
    .flatMap((t) => t.clips)
    .find((c) => c.tag === 'iframe' && Boolean(c.attrs['data-kator-template']));

  const aliasToAssetId = new Map(assets.map((a) => [a.aliasPath, a.assetId]));
  const actualAssetOrder = visualClips.map((c) => {
    const attrId = c.attrs['data-kator-media-id'];
    if (typeof attrId === 'string' && attrId.length > 0) return attrId;
    return aliasToAssetId.get(c.sourcePath) ?? c.sourcePath;
  });

  const orderMatches =
    actualAssetOrder.length === expectedAssetOrder.length &&
    actualAssetOrder.every((id, index) => id === expectedAssetOrder[index]);
  const usedContactSheets =
    (diagnosticsSummary?.contactSheetCount ?? 0) >= 1 &&
    (diagnosticsSummary?.contactSheetBytes ?? 0) > 0;

  return {
    passed: orderMatches && usedContactSheets,
    orderMatches,
    usedContactSheets,
    actualAssetOrder,
    expectedAssetOrder,
    clipCount: visualClips.length,
    templateClipId: templateClip?.id ?? null,
    contactSheetCount: diagnosticsSummary?.contactSheetCount ?? 0,
    contactSheetBytes: diagnosticsSummary?.contactSheetBytes ?? 0,
  };
}

async function verifyTemplateRendered(serverModule, pm, sm, templateClipId) {
  if (!templateClipId) return false;
  const serverConfig = serverModule.createDefaultServerConfig(
    0,
    serverModule.createLoopbackCapabilityToken(),
  );
  const server = await serverModule.startLocalServer(serverConfig, {
    projectManager: pm,
    sessionManager: sm,
  });
  try {
    const res = await fetch(
      `${server.url}/api/projects/${pm.readState().metadata.projectId}/templates/${templateClipId}`,
      { headers: { authorization: `Bearer ${serverConfig.capabilityToken}` } },
    );
    if (res.status !== 200 || res.headers.get('content-type') !== 'image/png') {
      return false;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.subarray(0, 4).toString('hex') === '89504e47';
  } finally {
    await server.close();
  }
}

export async function runEconomyEvaluation({
  config,
  workDir,
  serverModule,
  coreModule,
  contractsModule,
  createOfflineAdapter = null,
  env = process.env,
}) {
  if (!config) {
    throw new Error('Evaluation config is required.');
  }
  const isOfflineTest = typeof createOfflineAdapter === 'function';
  if (!isOfflineTest) {
    assertLiveExecutionAuthorized(env);
  }

  fs.mkdirSync(workDir, { recursive: true });
  const initialFilmHtml =
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=1920, height=1080"></head>' +
    '<body><section id="v1"></section><section id="a1"></section></body></html>';
  const defaultTimebase = { rateNumerator: 30, rateDenominator: 1 };

  let totalTurnsReserved = 0;
  let totalTurnsObserved = 0;
  let budgetExhausted = false;
  let stopReason = null;
  const repetitionResults = [];

  for (let rep = 1; rep <= config.repetitions; rep += 1) {
    const remainingBudget = config.maxTotalTurns - totalTurnsReserved;
    if (remainingBudget <= 0) {
      budgetExhausted = true;
      stopReason = 'TOTAL_TURN_BUDGET_EXHAUSTED';
      repetitionResults.push({
        repetition: rep,
        status: 'refused_budget',
        passed: false,
        reason: 'TOTAL_TURN_BUDGET_EXHAUSTED',
        visualSelection: null,
        editingCorrectness: null,
        economy: { turnsReserved: 0, turnsObserved: 0 },
      });
      continue;
    }

    // Reserve budget BEFORE invoking the provider so failed/timed-out runs still consume budget.
    const repTurnCap = Math.min(config.maxTurns, remainingBudget);
    totalTurnsReserved += repTurnCap;

    const repDir = path.join(workDir, `rep-${String(rep)}`);
    const mediaDir = path.join(repDir, 'media');
    const projectDir = path.join(repDir, 'project');
    const runtimeDir = path.join(repDir, 'runtime');
    const projectId = `proj-gate5-eval-rep-${String(rep)}`;

    const { assets, hiddenGroundTruth } = generateBlindEvalMediaFixtures(
      mediaDir,
      rep,
      coreModule.createRationalTime,
    );

    const pm = serverModule.ProjectManager.initialize({
      projectDir,
      runtimeDir,
      metadata: {
        schemaVersion: contractsModule.PHASE_0_PROJECT_SCHEMA_VERSION,
        projectId,
        name: `Gate5EvalRep${String(rep)}`,
        activeRevision: 'rev-0001',
        defaultTimebase,
        assets,
        locks: [],
      },
      initialFilmHtml,
    });

    let sm = null;
    try {
      let adapters;
      let policy;
      let providerKind = config.provider;

      if (isOfflineTest) {
        const offlineAdapter = createOfflineAdapter(rep, {
          assets,
          hiddenGroundTruth,
          projectManager: pm,
        });
        providerKind = offlineAdapter.kind;
        adapters = [offlineAdapter];
        policy = {
          allowLiveExecution: false,
          executionTimeoutMs: config.timeoutMs,
          maxTurnsPerProvider: repTurnCap,
        };
      } else {
        const liveOptions = serverModule.launcherProviderOptions(env);
        const matchingAdapter = liveOptions.adapters.find((a) => a.kind === config.provider);
        if (!matchingAdapter) {
          throw new Error(
            `Live provider ${config.provider} is not configured in launcherProviderOptions.`,
          );
        }
        adapters = [matchingAdapter];
        policy = {
          ...liveOptions.policy,
          executionTimeoutMs: config.timeoutMs,
          maxTurnsPerProvider: repTurnCap,
        };
      }

      sm = new serverModule.SessionManager(pm, {
        adapters,
        policy,
        autoApprovePermissions: true,
      });

      const session = sm.startSession({
        provider: providerKind,
        model: config.model,
        prompt: GATE5_EVAL_PROMPT,
        consentGranted: true,
      });
      const settled = await sm.waitForSessionSettled(session.sessionId);

      // Verify zero canonical mutation occurred before explicit approval.
      const revBeforeApproval = pm.readState().metadata.activeRevision;
      const noMutationBeforeApproval = revBeforeApproval === 'rev-0001';

      const proposals = pm.store.listProposals(projectId);
      let proposalApproved = false;
      if (settled.status === 'completed' && proposals.length > 0) {
        const latestProposal = proposals[proposals.length - 1];
        const applied = await pm.approveProposal(latestProposal.proposalId, revBeforeApproval);
        proposalApproved = applied.revisionId !== revBeforeApproval;
      }

      const bundle = await sm.diagnostics.exportBundle();
      const turnsObserved = bundle.summary.turnCount;
      totalTurnsObserved += turnsObserved;

      const originalsIntact = assets.every(
        (a) => sha256File(a.locator) === hiddenGroundTruth.hashes[a.assetId],
      );
      const groundTruth = validateGroundTruthRoughCut({
        compositionHtml: pm.readState().filmHtml,
        timebase: defaultTimebase,
        diagnosticsSummary: bundle.summary,
        assets,
        expectedAssetOrder: hiddenGroundTruth.expectedAssetOrder,
        coreModule,
      });
      const templateRendered = proposalApproved
        ? await verifyTemplateRendered(serverModule, pm, sm, groundTruth.templateClipId)
        : false;

      const passed =
        settled.status === 'completed' &&
        groundTruth.passed &&
        noMutationBeforeApproval &&
        proposalApproved &&
        templateRendered &&
        originalsIntact;

      repetitionResults.push({
        repetition: rep,
        status: settled.status,
        passed,
        errorCode: settled.errorCode ?? null,
        visualSelection: {
          passed: groundTruth.passed,
          orderMatches: groundTruth.orderMatches,
          usedContactSheets: groundTruth.usedContactSheets,
          actualAssetOrder: groundTruth.actualAssetOrder,
          expectedAssetOrder: groundTruth.expectedAssetOrder,
          permutation: hiddenGroundTruth.permutation,
        },
        editingCorrectness: {
          compiledRoughCutValid: groundTruth.clipCount === 3,
          noMutationBeforeApproval,
          proposalApproved,
          templateRendered,
          originalsIntact,
          repairAttempts: bundle.summary.repairAttempts,
          repairSuccesses: bundle.summary.repairSuccesses,
        },
        economy: {
          turnsReserved: repTurnCap,
          turnsObserved,
          toolAttempts: bundle.summary.toolAttempts,
          toolSuccesses: bundle.summary.toolSuccesses,
          toolFailures: bundle.summary.toolFailures,
          contactSheetCount: bundle.summary.contactSheetCount,
          contactSheetBytes: bundle.summary.contactSheetBytes,
          providerTokensAvailable: bundle.summary.providerTokensAvailable,
          inputTokens: bundle.summary.inputTokens,
          outputTokens: bundle.summary.outputTokens,
          estimatedCostUsd: bundle.summary.estimatedCostUsd,
          costProvenance: bundle.summary.costProvenance,
          avgTurnDurationMs: bundle.summary.avgTurnDurationMs,
        },
      });
    } finally {
      if (sm) {
        sm.diagnostics.stopIdleRetention();
        await sm.diagnostics.flush();
      }
      pm.close();
    }
  }

  const completedReps = repetitionResults.filter((r) => r.status === 'completed');
  const passedReps = repetitionResults.filter((r) => r.passed);
  const allOriginalsIntact = repetitionResults
    .filter((r) => r.editingCorrectness !== null)
    .every((r) => r.editingCorrectness.originalsIntact);

  return {
    schemaVersion: GATE5_EVAL_REPORT_SCHEMA,
    mode: isOfflineTest ? 'offline-test' : 'live',
    provider: config.provider,
    model: config.model,
    effort: config.effort,
    automaticRetries: config.automaticRetries,
    budget: {
      maxTurnsPerRepetition: config.maxTurns,
      maxTotalTurns: config.maxTotalTurns,
      timeoutMs: config.timeoutMs,
      requestedRepetitions: config.repetitions,
      totalTurnsReserved,
      totalTurnsObserved,
      budgetExhausted,
      stopReason,
    },
    summary: {
      passed: passedReps.length === config.repetitions && !budgetExhausted && allOriginalsIntact,
      repetitionsAttempted: repetitionResults.length,
      repetitionsCompleted: completedReps.length,
      repetitionsPassed: passedReps.length,
      allOriginalsIntact,
    },
    repetitions: repetitionResults,
  };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const config = parseAuthorizedLiveEvalConfig(process.env);

  if (!args.has('--execute')) {
    console.log(
      JSON.stringify(
        {
          status: 'preflight_config_valid',
          provider: config.provider,
          model: config.model,
          effort: config.effort,
          maxTurns: config.maxTurns,
          maxTotalTurns: config.maxTotalTurns,
          timeoutMs: config.timeoutMs,
          repetitions: config.repetitions,
          automaticRetries: config.automaticRetries,
        },
        null,
        2,
      ),
    );
    return;
  }

  assertLiveExecutionAuthorized(process.env);
  const [serverModule, coreModule, contractsModule] = await Promise.all([
    import('../../apps/server/dist/index.js'),
    import('../../packages/core/dist/index.js'),
    import('../../packages/contracts/dist/index.js'),
  ]);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-gate5-live-eval-'));
  const report = await runEconomyEvaluation({
    config,
    workDir,
    serverModule,
    coreModule,
    contractsModule,
    env: process.env,
  });

  if (config.outputPath) {
    fs.mkdirSync(path.dirname(config.outputPath), { recursive: true });
    fs.writeFileSync(config.outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
