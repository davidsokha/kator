import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';
import { RUST_PROGRAMS_DIR, rustProgramInputs } from './rust-programs.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pins = RUNTIME_TARGETS['win32-x64'];
const desktopDir = 'apps/desktop/src-tauri';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf8').replaceAll('\r\n', '\n');

/**
 * Slow build results worth keeping between runs. Each is checked when it is used: voice programs
 * and helper programs by their inputs and file digests, tool archives by their contents, and the
 * desktop program's libraries by Cargo.
 */
export const BUILD_CACHE_PATHS = [
  'build/runtime-deps/win32-x64/tools/whisper',
  'build/runtime-deps/win32-x64/tools/voxpocket',
  'build/tool-archives',
  `build/runtime-deps/win32-x64/${RUST_PROGRAMS_DIR}`,
  `${desktopDir}/target/release/build`,
];

/** Changes when any of them has to be built again. The desktop program itself does not count. */
export function buildCacheKey() {
  const { ocrWorker, speechWorker, separationWorker, kramaWorker, providerSandbox, ...tools } =
    pins;
  return sha256(
    JSON.stringify([
      tools,
      [ocrWorker, speechWorker, separationWorker, kramaWorker, providerSandbox].map((pin) =>
        rustProgramInputs(path.join(repoRoot, pin.crateDir), pin),
      ),
      // Without Kator's own version, which changes in every release.
      read(`${desktopDir}/Cargo.lock`).replace(/(name = "kator-.*"\nversion = ).*/g, '$1'),
      [
        'scripts/build-whisper-runtime.mjs',
        'scripts/build-voxpocket-runtime.mjs',
        'scripts/native-build.mjs',
        'scripts/runtime-cache.mjs',
        'scripts/voxpocket-worker.patch',
      ].map(read),
    ]),
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { node, git, ffmpeg, onnxruntime, sherpaOnnx, crispasrRuntime } = pins;
  console.log(
    `tools=${sha256(JSON.stringify([node, git, ffmpeg, onnxruntime, sherpaOnnx, crispasrRuntime]))}`,
  );
  console.log(`build=${buildCacheKey()}`);
  console.log(`paths<<END\n${BUILD_CACHE_PATHS.join('\n')}\nEND`);
}
