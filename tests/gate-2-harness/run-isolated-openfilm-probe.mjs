#!/usr/bin/env node
/**
 * Opt-in Gate 2 isolated OpenFilm feasibility harness.
 *
 * Enforces:
 * - Zero production workspace coupling (installs only in external os.tmpdir())
 * - Isolated HOME / XDG_* / npm cache and credential-stripped env allowlist
 * - Read-only source originals (chmod 0444/0555)
 * - Package provenance + Chromium compatibility checks
 * - Real OpenFilm CLI/rendering pipeline (`film look`, `film render` at 30fps & 29.97fps,
 *   VFR check, A/V sync export check, mid-render SIGTERM cancellation)
 * - Network isolation (`unshare --net`/`-rn` when kernel permits, else `strace -e trace=connect`
 *   verification flagging any non-loopback AF_INET/AF_INET6 connection and recording kernel limits)
 * - Reproducible JSON evidence output with binary GO / NO_GO decision
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ALLOW_INSTALL = process.argv.includes('--allow-install');
const ALLOW_STRACE_FALLBACK = process.argv.includes('--allow-strace-audit');
const OPENFILM_VERSION = '0.5.4';

function parseEvidencePath(argv) {
  const idx = argv.indexOf('--evidence-out');
  if (idx !== -1 && argv[idx + 1]) {
    return path.resolve(argv[idx + 1]);
  }
  return path.join(__dirname, '.out', 'gate-2-evidence.json');
}

/** Builds a minimal allowlist environment stripped of host Codex, Claude, GitHub, and cloud credentials. */
export function buildSanitizedEnv(sandboxRoot, playwrightBrowsersPath) {
  const homeDir = path.join(sandboxRoot, 'home');
  const xdgConfig = path.join(homeDir, '.config');
  const xdgCache = path.join(homeDir, '.cache');
  const xdgData = path.join(homeDir, '.local', 'share');
  const npmCache = path.join(sandboxRoot, 'npm-cache');
  for (const dir of [homeDir, xdgConfig, xdgCache, xdgData, npmCache]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TERM: process.env.TERM ?? 'xterm-256color',
    TZ: 'UTC',
    HOME: homeDir,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_CACHE_HOME: xdgCache,
    XDG_DATA_HOME: xdgData,
    npm_config_cache: npmCache,
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    OPENFILM_NO_BROWSER: '1',
    TMPDIR: path.join(sandboxRoot, 'tmp'),
    ...(playwrightBrowsersPath ? { PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath } : {}),
  };
}

function setReadOnlyRecursive(targetPath, readonly) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isDirectory()) {
    if (!readonly) {
      fs.chmodSync(targetPath, 0o755);
    }
    for (const entry of fs.readdirSync(targetPath)) {
      setReadOnlyRecursive(path.join(targetPath, entry), readonly);
    }
    if (readonly) {
      fs.chmodSync(targetPath, 0o555);
    }
  } else if (stat.isFile()) {
    fs.chmodSync(targetPath, readonly ? 0o444 : 0o644);
  }
}

function detectOfflineRunner() {
  for (const flag of ['--net', '-rn']) {
    try {
      execFileSync('unshare', [flag, '--', 'true'], { stdio: 'ignore' });
      return { mode: 'unshare', flag };
    } catch {
      // Try next isolation mode.
    }
  }
  return { mode: 'unavailable', flag: null };
}

function runWithNetworkAudit(runner, cmd, args, cwd, env, traceLogPath) {
  if (runner.mode === 'unshare') {
    return execFileSync('unshare', [runner.flag, '--', cmd, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }
  if (!ALLOW_STRACE_FALLBACK) {
    throw new Error(
      'Kernel network namespace isolation (`unshare --net` / `unshare -rn`) is unavailable on this host. ' +
        'Run in an environment permitting network namespaces or pass --allow-strace-audit for syscall egress auditing (note: strace alone observes rather than blocks sockets).',
    );
  }

  const output = execFileSync(
    'strace',
    ['-f', '-e', 'trace=connect', '-o', traceLogPath, cmd, ...args],
    {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const trace = fs.readFileSync(traceLogPath, 'utf8');
  const remoteConnects = trace
    .split(/\r?\n/)
    .filter((line) => /AF_INET6?/.test(line) && !/127\.0\.0\.1|::1/.test(line));
  if (remoteConnects.length > 0) {
    throw new Error(
      `Observed non-loopback network connect() calls during offline pipeline run:\n${remoteConnects.slice(0, 10).join('\n')}`,
    );
  }
  return output;
}

async function main() {
  if (!ALLOW_INSTALL) {
    console.error(
      'Gate 2 isolated execution requires explicit approval (--allow-install).\n' +
        'When approved, this probe runs inside an isolated temp HOME/env outside the workspace,\n' +
        'locks source fixtures read-only, executes OpenFilm pipeline checks, and outputs Go/No-Go evidence.',
    );
    process.exit(2);
  }

  const evidenceOutPath = parseEvidencePath(process.argv.slice(2));
  const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-gate2-sandbox-'));
  const originalsDir = path.join(sandboxRoot, 'originals');
  const workDir = path.join(sandboxRoot, 'work');
  const ntscDir = path.join(sandboxRoot, 'work-ntsc');
  const syncDir = path.join(sandboxRoot, 'work-sync');
  const vfrDir = path.join(sandboxRoot, 'work-vfr');
  const exportDir = path.join(sandboxRoot, 'exports');
  const pkgDir = path.join(sandboxRoot, 'openfilm-pkg');
  const tmpDir = path.join(sandboxRoot, 'tmp');
  const isolatedBrowsers = path.join(sandboxRoot, 'browsers');

  for (const dir of [
    originalsDir,
    workDir,
    ntscDir,
    syncDir,
    vfrDir,
    exportDir,
    pkgDir,
    tmpDir,
    isolatedBrowsers,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const sanitizedEnv = buildSanitizedEnv(sandboxRoot, isolatedBrowsers);
  const networkRunner = detectOfflineRunner();
  const evidence = {
    executedAt: new Date().toISOString(),
    openfilmVersion: OPENFILM_VERSION,
    sandboxRoot,
    networkIsolation: {
      mode:
        networkRunner.mode === 'unshare' ? `unshare ${networkRunner.flag}` : 'blocked-no-userns',
      straceFallbackUsed: networkRunner.mode !== 'unshare' && ALLOW_STRACE_FALLBACK,
    },
    checks: {},
    verdict: 'NO_GO',
  };

  try {
    // 1. Generate synthetic fixtures in originals/
    execFileSync(
      process.execPath,
      [path.join(__dirname, 'generate-fixtures.mjs'), '--quick', '--out-dir', originalsDir],
      { env: sanitizedEnv, stdio: 'inherit' },
    );

    const manifest = JSON.parse(fs.readFileSync(path.join(originalsDir, 'manifest.json'), 'utf8'));
    const vfrFixture = manifest.fixtures?.find((f) => f.file === 'clip-vfr.mp4');
    if (!vfrFixture || !Number.isFinite(vfrFixture.durationSec)) {
      throw new Error('manifest.json is missing valid clip-vfr.mp4 durationSec');
    }
    const vfrTrimEndSec = Math.floor((vfrFixture.durationSec - 0.05) * 10) / 10;

    const origFilm = fs.readFileSync(path.join(originalsDir, 'film.html'), 'utf8');
    fs.writeFileSync(
      path.join(workDir, 'film.html'),
      origFilm.replaceAll('src="clip-', 'src="assets/originals/clip-'),
      'utf8',
    );
    fs.copyFileSync(path.join(originalsDir, 'title.html'), path.join(workDir, 'title.html'));

    // NTSC 29.97 composition (30 frames = 1.001s)
    fs.writeFileSync(
      path.join(ntscDir, 'film.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-ntsc"><video id="ntsc" src="assets/originals/clip-2997.mp4#t=0,1.001" at="0"></video></section></body></html>\n`,
      'utf8',
    );

    // A/V sync composition
    fs.writeFileSync(
      path.join(syncDir, 'film.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-sync"><video id="sync" src="assets/originals/sync-flash.mp4#t=0,3" at="0"></video></section></body></html>\n`,
      'utf8',
    );

    // VFR composition (trimmed strictly within measured duration)
    fs.writeFileSync(
      path.join(vfrDir, 'film.html'),
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"></head><body><section id="track-vfr"><video id="vfr" src="assets/originals/clip-vfr.mp4#t=0,${String(vfrTrimEndSec)}" at="0"></video></section></body></html>\n`,
      'utf8',
    );

    setReadOnlyRecursive(originalsDir, true);

    // 2. Install pinned openfilm inside isolated sandbox and record provenance
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'kator-gate2-probe', private: true, type: 'module' }, null, 2),
    );
    execFileSync('npm', ['install', `openfilm@${OPENFILM_VERSION}`], {
      cwd: pkgDir,
      env: sanitizedEnv,
      stdio: 'inherit',
    });

    const mediaLinks = await import(
      pathToFileURL(path.join(pkgDir, 'node_modules/openfilm/src/media-links.mjs')).href
    );
    mediaLinks.addLinkedPlaces([originalsDir]);
    const linkedAt = Date.now();
    for (const dir of [workDir, ntscDir, syncDir, vfrDir]) {
      fs.mkdirSync(path.join(dir, '.openfilm'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.openfilm', 'opened'), '');
      mediaLinks.changeMediaReferences(dir, () => [
        { name: 'assets/originals', to: originalsDir, directory: true, added: linkedAt },
      ]);
    }

    const lockfile = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package-lock.json'), 'utf8'));
    const openfilmEntry = lockfile.packages?.['node_modules/openfilm'] ?? {};
    evidence.checks.provenance = {
      version: openfilmEntry.version ?? null,
      resolved: openfilmEntry.resolved ?? null,
      integrity: openfilmEntry.integrity ?? null,
      license: openfilmEntry.license ?? null,
      dependencies: Object.keys(openfilmEntry.dependencies ?? {}),
    };

    // 3. Install matching Playwright Chromium in isolated browser directory
    const pwBin = path.join(pkgDir, 'node_modules', '.bin', 'playwright-core');
    if (fs.existsSync(pwBin)) {
      execFileSync(pwBin, ['install', 'chromium'], { env: sanitizedEnv, stdio: 'inherit' });
    }

    const openfilmBin = path.join(pkgDir, 'node_modules', '.bin', 'openfilm');

    // 4. Run real OpenFilm pipeline (`film look` determinism + `film render` exports) offline/audited
    const lookStdout = runWithNetworkAudit(
      networkRunner,
      openfilmBin,
      ['film', 'look', '0.5', '2.5'],
      workDir,
      sanitizedEnv,
      path.join(sandboxRoot, 'strace-look.log'),
    );
    evidence.checks.openfilmLook = { ok: true, output: lookStdout.trim() };

    const mainExport = path.join(exportDir, 'showcase.mp4');
    const renderStdout = runWithNetworkAudit(
      networkRunner,
      openfilmBin,
      ['film', 'render', '--out', mainExport, '--fps', '30'],
      workDir,
      sanitizedEnv,
      path.join(sandboxRoot, 'strace-render.log'),
    );
    evidence.checks.openfilmRender = { ok: true, output: renderStdout.trim() };

    const ntscExport = path.join(exportDir, 'ntsc-2997.mp4');
    runWithNetworkAudit(
      networkRunner,
      openfilmBin,
      ['film', 'render', '--out', ntscExport, '--fps', '29.97'],
      ntscDir,
      sanitizedEnv,
      path.join(sandboxRoot, 'strace-ntsc.log'),
    );
    evidence.checks.ntsc2997Export = { ok: true };

    const syncExport = path.join(exportDir, 'sync-export.mp4');
    runWithNetworkAudit(
      networkRunner,
      openfilmBin,
      ['film', 'render', '--out', syncExport, '--fps', '30'],
      syncDir,
      sanitizedEnv,
      path.join(sandboxRoot, 'strace-sync.log'),
    );

    const vfrExport = path.join(exportDir, 'vfr-export.mp4');
    try {
      runWithNetworkAudit(
        networkRunner,
        openfilmBin,
        ['film', 'render', '--out', vfrExport, '--fps', '30'],
        vfrDir,
        sanitizedEnv,
        path.join(sandboxRoot, 'strace-vfr.log'),
      );
      evidence.checks.vfrHandling = {
        outcome: 'rendered',
        requestedDurationSec: vfrTrimEndSec,
        file: vfrExport,
      };
    } catch (vfrErr) {
      const msg = vfrErr instanceof Error ? vfrErr.message : String(vfrErr);
      if (/404|no such file|not found|ends past/i.test(msg)) {
        throw new Error(
          `VFR fixture failed due to path or trim error instead of VFR handling: ${msg}`,
        );
      }
      evidence.checks.vfrHandling = {
        outcome: 'explicit_error',
        requestedDurationSec: vfrTrimEndSec,
        message: msg,
      };
    }

    // 5. Mid-render cancellation check
    const cancelledExport = path.join(exportDir, 'cancelled.mp4');
    const cancelChild = spawn(openfilmBin, ['film', 'render', '--out', cancelledExport], {
      cwd: workDir,
      env: sanitizedEnv,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    cancelChild.kill('SIGTERM');
    await new Promise((resolve) => cancelChild.once('exit', resolve));
    if (fs.existsSync(cancelledExport)) {
      throw new Error('Cancelled render unexpectedly published final export file.');
    }
    evidence.checks.cancellation = { ok: true, publishedPartialFile: false };

    // 6. Verify source hashes, export streams/durations, and A/V flash-impulse sync
    execFileSync(
      process.execPath,
      [
        path.join(__dirname, 'verify-media.mjs'),
        '--manifest',
        path.join(originalsDir, 'manifest.json'),
        '--export',
        mainExport,
        '--expected-duration',
        '6',
        '--verify-sync',
        syncExport,
      ],
      { env: sanitizedEnv, stdio: 'inherit' },
    );

    evidence.checks.sourceIntegrityAndSync = { ok: true };
    if (networkRunner.mode === 'unshare') {
      evidence.verdict = 'GO';
      console.log('Gate 2 isolated execution PASSED (GO).');
    } else {
      evidence.verdict = 'NO_GO';
      evidence.error =
        'Hard network namespace isolation (`unshare --net`) unavailable on host kernel; strace audit only.';
      process.exitCode = 1;
    }
  } catch (error) {
    evidence.error = error instanceof Error ? error.message : String(error);
    evidence.verdict = 'NO_GO';
    console.error('Gate 2 isolated execution FAILED (NO_GO):', evidence.error);
    process.exitCode = 1;
  } finally {
    fs.mkdirSync(path.dirname(evidenceOutPath), { recursive: true });
    fs.writeFileSync(evidenceOutPath, `${JSON.stringify(evidence, null, 2)}\n`);
    if (fs.existsSync(originalsDir)) {
      setReadOnlyRecursive(originalsDir, false);
    }
    fs.rmSync(sandboxRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
