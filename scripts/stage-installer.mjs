// Builds everything the installers hold: the app and tools in build/desktop, and the desktop
// program in target/release. They do not depend on each other, so both run at the same time.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const children = new Set();

function run(label, script, ...args) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: repoRoot, stdio: 'inherit' });
    children.add(child);
    child.once('error', reject);
    child.once('exit', (code) => {
      children.delete(child);
      if (code !== 0) return reject(new Error(`${label} failed (exit ${code})`));
      console.log(`${label}: ${((Date.now() - started) / 1000).toFixed(0)} s`);
      resolve();
    });
  });
}

async function stageRuntime() {
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error('Run this through pnpm: pnpm desktop:release:stage');
  const runtime = 'build/runtime-installer';
  await run('Build app', pnpm, 'build');
  await run(
    'Package',
    'scripts/package-runtime.mjs',
    '--without-cuda',
    '--require-engines',
    '--out',
    runtime,
  );
  await run('Split', 'scripts/split-runtime.mjs', runtime);
}

try {
  await Promise.all([
    stageRuntime(),
    run(
      'Desktop program',
      'node_modules/@tauri-apps/cli/tauri.js',
      'build',
      '--no-bundle',
      '--ci',
      '--config',
      JSON.stringify({ bundle: { resources: null } }),
    ),
  ]);
} catch (error) {
  for (const child of children) child.kill();
  console.error(error.message);
  process.exit(1);
}
