#!/usr/bin/env node
/**
 * Reproducible Gate 3 verification & evidence collector.
 *
 * Runs workspace formatting, baseline, typecheck, unit/integration tests, and builds across the
 * four Phase 0 packages, checks offline Codex/Claude CLI sandbox flags, and enforces explicit
 * opt-in consent before attempting any live external provider invocation.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runPnpmJsonTests(pkgDir, label) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-gate3-vitest-'));
  const reportPath = path.join(tmpDir, 'report.json');
  try {
    execFileSync(
      'pnpm',
      [
        '--filter',
        label,
        'exec',
        'vitest',
        'run',
        '--config',
        '../../vitest.config.ts',
        '--root',
        '.',
        '--reporter=json',
        `--outputFile=${reportPath}`,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
    const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    return {
      package: label,
      directory: pkgDir,
      numTotalTestSuites: parsed.numTotalTestSuites ?? 0,
      numPassedTestSuites: parsed.numPassedTestSuites ?? 0,
      numTotalTests: parsed.numTotalTests ?? 0,
      numPassedTests: parsed.numPassedTests ?? 0,
      numFailedTests: parsed.numFailedTests ?? 0,
      success: Boolean(parsed.success),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function inspectCliOffline(binName, helpArgs) {
  try {
    const versionOut = execFileSync(binName, ['--version'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 5000,
    }).trim();
    const helpOut = execFileSync(binName, helpArgs, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 5000,
    });
    return { installed: true, version: versionOut, helpLength: helpOut.length, helpText: helpOut };
  } catch {
    return { installed: false, version: null, helpLength: 0, helpText: '' };
  }
}

function main() {
  const preserve = process.argv.includes('--preserve-evidence');
  const allowLiveCodex = process.argv.includes('--allow-live-codex');
  const allowLiveClaude = process.argv.includes('--allow-live-claude');
  const liveEnvConsent = process.env['KATOR_LIVE_PROVIDER_CONSENT'] === '1';

  if ((allowLiveCodex || allowLiveClaude) && !liveEnvConsent) {
    throw new Error(
      'Refusing live provider run: explicit KATOR_LIVE_PROVIDER_CONSENT=1 environment authorization is required alongside --allow-live-* flags.',
    );
  }

  execFileSync('pnpm', ['check:baseline'], { cwd: REPO_ROOT, stdio: 'inherit' });
  execFileSync('pnpm', ['fmt:check'], { cwd: REPO_ROOT, stdio: 'inherit' });
  execFileSync('pnpm', ['typecheck'], { cwd: REPO_ROOT, stdio: 'inherit' });
  execFileSync('pnpm', ['build'], { cwd: REPO_ROOT, stdio: 'inherit' });

  const packageTests = [
    runPnpmJsonTests('packages/contracts', '@kator/contracts'),
    runPnpmJsonTests('packages/kator-core', '@kator/core'),
    runPnpmJsonTests('apps/server', '@kator/server'),
    runPnpmJsonTests('apps/web', '@kator/web'),
  ];

  const totalTests = packageTests.reduce((s, p) => s + p.numTotalTests, 0);
  const totalPassed = packageTests.reduce((s, p) => s + p.numPassedTests, 0);
  const allSuitesPassed = packageTests.every((p) => p.success && p.numFailedTests === 0);

  const codexProbe = inspectCliOffline('codex', ['exec', '--help']);
  const claudeProbe = inspectCliOffline('claude', ['--help']);

  const summary = {
    executedAt: new Date().toISOString(),
    nodeVersion: process.version,
    gitCommit: execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim(),
    workspacePackages: packageTests,
    totals: {
      totalTests,
      totalPassed,
      allSuitesPassed,
    },
    offlineCliCapabilities: {
      codex: {
        installed: codexProbe.installed,
        version: codexProbe.version,
        supportsReadOnlySandbox: codexProbe.helpText.includes('read-only'),
        supportsJsonOutput: codexProbe.helpText.includes('--json'),
        supportsIgnoreUserConfig: codexProbe.helpText.includes('--ignore-user-config'),
        supportsOutputSchema: codexProbe.helpText.includes('--output-schema'),
      },
      claude: {
        installed: claudeProbe.installed,
        version: claudeProbe.version,
        supportsRestrictedMode: claudeProbe.helpText.includes('--restricted'),
        supportsStrictMcpConfig: claudeProbe.helpText.includes('--strict-mcp-config'),
        supportsStreamJson: claudeProbe.helpText.includes('stream-json'),
        supportsNoSessionPersistence: claudeProbe.helpText.includes('--no-session-persistence'),
        supportsJsonSchema: claudeProbe.helpText.includes('--json-schema'),
      },
    },
    liveProviderStatus: {
      codex: {
        status: 'skipped_consent_required',
        note: 'Routine Gate 3 verification exercises CodexCliAdapter via detached hermetic subprocesses; live network API execution requires explicit KATOR_LIVE_PROVIDER_CONSENT=1 authorization.',
      },
      claude: {
        status: 'skipped_consent_required',
        note: 'Routine Gate 3 verification exercises ClaudeCliAdapter via detached hermetic subprocesses; live network API execution requires explicit KATOR_LIVE_PROVIDER_CONSENT=1 authorization.',
      },
    },
    gate3ChecksPassed: allSuitesPassed,
  };

  if (preserve) {
    const outDir = path.join(REPO_ROOT, 'docs', 'evidence', 'gate-3');
    fs.mkdirSync(outDir, { recursive: true });
    const sanitized = JSON.stringify(summary, null, 2).replaceAll(REPO_ROOT, '<repo>');
    fs.writeFileSync(path.join(outDir, 'gate-3-summary.json'), `${sanitized}\n`, 'utf8');
    console.log(`Preserved sanitized Gate 3 summary in ${outDir}/gate-3-summary.json`);
  }

  if (!allSuitesPassed) {
    process.exitCode = 1;
  }
}

main();
