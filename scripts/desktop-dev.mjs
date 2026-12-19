#!/usr/bin/env node
/**
 * Fast desktop dev launcher:
 * - Reuses existing `build/runtime` if already staged (only runs `pnpm package:runtime` when missing).
 * - Starts Vite HMR on http://127.0.0.1:5173 for sub-100ms UI hot reload inside the Tauri window.
 * - Launches Tauri dev with KATOR_DEV_FRONTEND_URL pointing at the loopback Vite server while
 *   keeping the real local Kator backend sidecar connected.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = path.join(repoRoot, 'build', 'runtime', 'runtime-manifest.json');
const isWin = process.platform === 'win32';
const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
const devPort = Number(process.env['KATOR_DEV_PORT'] || 5173);
const devUrl = `http://127.0.0.1:${devPort}`;

if (!fs.existsSync(manifestPath)) {
  console.log(
    '[desktop:dev] build/runtime missing — staging runtime once via pnpm package:runtime',
  );
  const stage = spawnSync(pnpmCmd, ['package:runtime'], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: isWin,
  });
  if (stage.status !== 0) {
    process.exit(stage.status ?? 1);
  }
} else {
  console.log(
    '[desktop:dev] Reusing existing build/runtime (run pnpm package:runtime if workers changed)',
  );
}

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
    } catch {
      // Wait for Vite to bind
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

const vite = spawn(
  pnpmCmd,
  [
    '--filter',
    '@kator/web',
    'exec',
    'vite',
    '--host',
    '127.0.0.1',
    '--port',
    String(devPort),
    '--strictPort',
  ],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: isWin,
  },
);

let tauri = null;
function cleanup() {
  if (tauri && !tauri.killed) tauri.kill();
  if (!vite.killed) vite.kill();
}
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(143);
});

try {
  await waitForServer(devUrl);
  console.log(`[desktop:dev] Vite HMR ready at ${devUrl} — launching Kator Desktop`);
  tauri = spawn(
    pnpmCmd,
    ['exec', 'tauri', 'dev', '--config', 'apps/desktop/src-tauri/tauri.conf.json'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
      shell: isWin,
      env: {
        ...process.env,
        KATOR_DEV_FRONTEND_URL: devUrl,
      },
    },
  );
  tauri.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
} catch (err) {
  console.error('[desktop:dev]', err instanceof Error ? err.message : String(err));
  cleanup();
  process.exit(1);
}
