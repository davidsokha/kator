/**
 * Writes the optional NVIDIA acceleration package (the CUDA voice worker) to
 * `build/cuda-voice-package/<version>/` from the verified VoxPocket build, so it can be installed
 * from a folder or published. Fails when a file differs from the digests pinned in
 * `packages/contracts/src/local-models.ts`, which is what Kator accepts; re-pin after a rebuild.
 *
 *   pnpm runtime:voxpocket && pnpm --filter @kator/contracts build
 *   node scripts/export-cuda-voice-package.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_MODEL_INVENTORY } from '../packages/contracts/dist/local-models.js';
import { findPreparedVoxpocket } from './runtime-cache.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = 'win32-x64';
const pin = RUNTIME_TARGETS[target].voxpocketRuntime;
const pkg = LOCAL_MODEL_INVENTORY.find((entry) => entry.id === 'voxpocket-cuda');
const prepared = findPreparedVoxpocket(path.join(repoRoot, 'build', 'runtime-deps', target), {
  target,
  pin,
});
if (!prepared?.metadata.variants.includes('cuda')) {
  throw new Error('No verified CUDA voice build. Run "pnpm runtime:voxpocket" first.');
}
if (pkg.workerVersion !== pin.version) {
  throw new Error(`The package pins worker ${pkg.workerVersion}, but the build is ${pin.version}.`);
}
const { files } = prepared.metadata;
const sourceOf = (name) => (files[`cuda/${name}`] ? `cuda/${name}` : name);
const stale = pkg.artifacts.filter((a) => files[sourceOf(a.relativePath)] !== a.sha256);
if (stale.length) {
  const actual = stale.map((a) => {
    const source = sourceOf(a.relativePath);
    const file = path.join(prepared.cacheDir, source);
    return `  ${a.relativePath}  ${fs.existsSync(file) ? fs.statSync(file).size : 'missing'}  ${files[source]}`;
  });
  throw new Error(`The build differs from the pinned package. Built files:\n${actual.join('\n')}`);
}
const outDir = path.join(repoRoot, 'build', 'cuda-voice-package', pin.version);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
for (const { relativePath } of pkg.artifacts) {
  fs.copyFileSync(
    path.join(prepared.cacheDir, sourceOf(relativePath)),
    path.join(outDir, relativePath),
  );
}
console.log(`Exported ${pkg.model} ${pin.version} (${pkg.totalBytes} bytes) to ${outDir}`);
