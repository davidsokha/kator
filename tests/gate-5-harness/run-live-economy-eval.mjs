#!/usr/bin/env node
/**
 * Gate 5 PR G — Live economy evaluation preflight validator.
 *
 * Validates explicit owner authorization, native Codex/Claude sign-in profile
 * volumes, model, effort, turn/timeout budgets, and repetition counts before
 * any future authorized Gate 5 exit evaluation run.
 *
 * Note: This script is a preflight validator only; it does not generate media,
 * invoke live providers, or collect live evaluation evidence.
 */
import { pathToFileURL } from 'node:url';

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
  const maxTurns = Number(env['KATOR_LIVE_EVAL_MAX_TURNS']);
  const timeoutMs = Number(env['KATOR_LIVE_EVAL_TIMEOUT_MS']);
  const repetitions = Number(env['KATOR_LIVE_EVAL_REPETITIONS'] ?? '3');
  if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 10) {
    throw new Error('Live economy evaluation blocked: KATOR_LIVE_EVAL_MAX_TURNS must be 1..10.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 600_000) {
    throw new Error(
      'Live economy evaluation blocked: KATOR_LIVE_EVAL_TIMEOUT_MS must be 10000..600000.',
    );
  }
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 5) {
    throw new Error('Live economy evaluation blocked: KATOR_LIVE_EVAL_REPETITIONS must be 1..5.');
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

  return {
    provider,
    model,
    effort,
    maxTurns,
    timeoutMs,
    repetitions,
    profileVolume: profileVolumes[provider],
    fixtureSpec: {
      clips: [
        { assetId: 'asset-red-intro', visualColor: 'red', role: 'opening_hook' },
        { assetId: 'asset-blue-main', visualColor: 'blue', role: 'main_action' },
        { assetId: 'asset-green-outro', visualColor: 'green', role: 'closing_card' },
      ],
      requireContactSheetSelection: true,
    },
  };
}

async function main() {
  const config = parseAuthorizedLiveEvalConfig(process.env);
  console.log(
    JSON.stringify(
      {
        status: 'preflight_config_valid',
        provider: config.provider,
        model: config.model,
        effort: config.effort,
        maxTurns: config.maxTurns,
        timeoutMs: config.timeoutMs,
        repetitions: config.repetitions,
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
