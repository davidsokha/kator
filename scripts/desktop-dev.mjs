#!/usr/bin/env node
import { prepareDevEngines } from './desktop-dev-engines.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { cargoDevEnv, devConfig } from './desktop-dev-config.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = process.env.KATOR_RUNTIME_ROOT
  ? path.resolve(process.env.KATOR_RUNTIME_ROOT)
  : path.join(repoRoot, 'build', 'runtime');
const manifestPath = path.join(runtime, 'runtime-manifest.json');
const isWin = process.platform === 'win32';
const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
const devPort = Number(process.env['KATOR_DEV_PORT'] || 5173);
if (!Number.isInteger(devPort) || devPort < 1 || devPort > 65535 || devPort === 80) {
  throw new Error('Invalid KATOR_DEV_PORT');
}
const devUrl = `http://127.0.0.1:${devPort}`;

if (!fs.existsSync(manifestPath)) {
  if (process.env.KATOR_RUNTIME_ROOT)
    throw new Error('Missing runtime manifest in KATOR_RUNTIME_ROOT');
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
}

const require = createRequire(import.meta.url);
const web = path.join(repoRoot, 'apps', 'web');
const tauriCli = require.resolve('@tauri-apps/cli/tauri.js');
const viteModule = require.resolve('vite', { paths: [web] });
const { createServer } = await import(pathToFileURL(viteModule).href);
const vite = await createServer({
  root: web,
  server: { host: '127.0.0.1', port: devPort, strictPort: true },
});

try {
  // Bind our own port before handing a privileged WebView its URL. Vite can
  // optimize dependencies while Cargo builds, without a polling or HTTP gate.
  await vite.listen();
  console.log('[desktop:dev] Vite listening at ' + devUrl + ' — starting desktop');
  if (isWin && process.arch === 'x64' && !process.env.KATOR_RUNTIME_ROOT) {
    // Build sequentially because the native engines share a compiler download cache.
    // The editor remains usable while the workers are prepared.
    void prepareDevEngines(repoRoot, runtime).catch((err) =>
      console.error('[desktop:dev] Engine setup failed:', err.message),
    );
  }
  const tauri = spawn(process.execPath, [tauriCli, 'dev', '--config', devConfig], {
    cwd: path.join(repoRoot, 'apps', 'desktop', 'src-tauri'),
    stdio: 'inherit',
    env: {
      ...process.env,
      ...cargoDevEnv(repoRoot),
      KATOR_RUNTIME_ROOT: runtime,
      KATOR_DEV_FRONTEND_URL: devUrl,
    },
  });
  const stop = () => tauri.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    process.exitCode = await new Promise((resolve, reject) => {
      tauri.once('error', reject);
      tauri.once('exit', (code) => resolve(code ?? 1));
    });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} finally {
  await vite.close();
}
