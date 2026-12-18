/**
 * Builds whisper.cpp `whisper-cli` from its pinned release commit as two portable variants:
 *
 * - `cpu/`: AVX2 baseline, no GPU code. Always shipped; the fallback on every machine.
 * - `vulkan/`: the same build plus ggml's Vulkan backend. It loads the GPU driver's vulkan-1.dll
 *   at run time, so no Vulkan loader or GPU library is bundled. The server selects it
 *   automatically when a suitable GPU is present (docs/research/gpu-backends/).
 *
 * Every download (CMake, Ninja and the build-time Vulkan SDK pieces from conda-forge) is verified
 * against `runtime-pins.mjs`; the upstream checkout is verified to be the pinned commit. Output
 * goes to `build/runtime-deps/<target>/tools/whisper/<version>-<inputs hash>/` with a metadata
 * file recording every staged file's SHA-256, which packaging re-verifies.
 *
 * Requirements (Windows x64): Visual Studio 2022 with the C++ workload, and Git.
 *
 *   node scripts/build-whisper-runtime.mjs [--force] [--jobs N]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cmakeBuild,
  findVcRuntime,
  findVcvars,
  isolatedStartupCheck,
  msvcVersion,
  prepareBuildTools,
  run,
  systemTar,
  writeHeaderLicense,
} from './native-build.mjs';
import {
  findPreparedWhisper,
  verifyPreparedWhisper,
  whisperBuildInputs,
  whisperCacheDirectory,
  WHISPER_VARIANTS,
  writeWhisperMetadata,
} from './runtime-cache.mjs';
import { ensureVerifiedArchive } from './runtime-download.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const target = `${process.platform}-${process.arch}`;
if (target !== 'win32-x64') {
  throw new Error(`The whisper.cpp runtime build is only defined for win32-x64, not ${target}.`);
}
const pin = RUNTIME_TARGETS[target].whisperRuntime;
const force = args.includes('--force');
const jobs = Number(argValue('--jobs', String(Math.min(8, os.availableParallelism()))));

const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const downloadsDir = path.join(cacheRoot, '_downloads');
// Short paths: MSVC still trips over long Windows paths in deep CMake trees.
const workRoot = path.join(repoRoot, 'build', 'wsp-rt');
const sourceDir = path.join(workRoot, 'src');
const vulkanEnv = path.join(workRoot, 'vulkan-sdk');
const vulkanInfo = path.join(workRoot, 'vulkan-info');

/** Portable CPU code, only whisper-cli, no SDL, curl, server or tests. */
const COMMON_CMAKE_ARGS = [
  '-G',
  'Ninja',
  '-DCMAKE_BUILD_TYPE=Release',
  '-DBUILD_SHARED_LIBS=OFF',
  '-DGGML_CCACHE=OFF',
  '-DGGML_NATIVE=OFF',
  '-DGGML_AVX=ON',
  '-DGGML_AVX2=ON',
  '-DGGML_FMA=ON',
  '-DGGML_F16C=ON',
  '-DGGML_BMI2=ON',
  '-DWHISPER_BUILD_TESTS=OFF',
  '-DWHISPER_BUILD_EXAMPLES=ON',
  '-DWHISPER_BUILD_SERVER=OFF',
  '-DWHISPER_SDL2=OFF',
  '-DWHISPER_CURL=OFF',
  '-DGGML_CUDA=OFF',
];
const cmakeArgsRecord = {
  cpu: [...COMMON_CMAKE_ARGS, '-DGGML_VULKAN=OFF'],
  vulkan: [...COMMON_CMAKE_ARGS, '-DGGML_VULKAN=ON'],
};
const buildInputs = whisperBuildInputs(pin, cmakeArgsRecord);
const cacheDir = whisperCacheDirectory(cacheRoot, pin, buildInputs);

/** Notices every build must carry; an older staging without them is rebuilt. */
const REQUIRED_NOTICES = [
  'WHISPER-CPP-LICENSE.txt',
  'MINIAUDIO-LICENSE.txt',
  'STB-VORBIS-LICENSE.txt',
  'VULKAN-HEADERS-LICENSE.Apache-2.0.txt',
  'VULKAN-HEADERS-LICENSE.MIT.txt',
];

const existing = findPreparedWhisper(cacheRoot, { target, pin });
if (
  !force &&
  existing &&
  existing.cacheDir === path.resolve(cacheDir) &&
  REQUIRED_NOTICES.every((file) => existing.metadata.files[file])
) {
  console.log(`whisper.cpp runtime ${pin.version} is already built and verified: ${cacheDir}`);
  process.exit(0);
}

/**
 * Unpacks the pinned conda-forge packages (zip containers holding zstd tarballs) into one
 * private prefix used only while building. Rebuilt from the verified archives on every run.
 */
async function prepareVulkanSdk() {
  for (const dir of [vulkanEnv, vulkanInfo]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const unpackDir = path.join(workRoot, 'vulkan-unpack');
  for (const tool of pin.vulkanBuildTools) {
    const archive = await ensureVerifiedArchive(tool, downloadsDir, tool.name, false);
    fs.rmSync(unpackDir, { recursive: true, force: true });
    fs.mkdirSync(unpackDir, { recursive: true });
    run(systemTar(), ['-xf', archive, '-C', unpackDir]);
    const entries = fs.readdirSync(unpackDir);
    const payload = entries.find((name) => /^pkg-.*\.tar\.zst$/.test(name));
    const info = entries.find((name) => /^info-.*\.tar\.zst$/.test(name));
    if (!payload || !info) {
      throw new Error(`${tool.archiveName} is not a conda package (pkg/info payloads missing).`);
    }
    run(systemTar(), ['-xf', path.join(unpackDir, payload), '-C', vulkanEnv]);
    // Package metadata (including its license files) stays per package, outside the prefix.
    const infoDir = path.join(vulkanInfo, tool.name);
    fs.mkdirSync(infoDir, { recursive: true });
    run(systemTar(), ['-xf', path.join(unpackDir, info), '-C', infoDir]);
  }
  fs.rmSync(unpackDir, { recursive: true, force: true });
  const library = path.join(vulkanEnv, 'Library');
  for (const required of ['bin/glslc.exe', 'lib/vulkan-1.lib', 'include/vulkan/vulkan.h']) {
    if (!fs.existsSync(path.join(library, ...required.split('/')))) {
      throw new Error(`The Vulkan build tools are missing ${required}.`);
    }
  }
  return library;
}

function git(...gitArgs) {
  return spawnSync('git', ['-C', sourceDir, ...gitArgs], { encoding: 'utf8' });
}

function prepareSource() {
  if (fs.existsSync(path.join(sourceDir, '.git'))) {
    const clean = !git('status', '--porcelain', '--untracked-files=all').stdout?.trim();
    if (git('rev-parse', 'HEAD').stdout?.trim() === pin.upstreamCommit && clean) {
      console.log('Reusing the pinned whisper.cpp checkout.');
      return;
    }
  } else {
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.mkdirSync(sourceDir, { recursive: true });
    run('git', ['-C', sourceDir, 'init', '--quiet']);
    run('git', ['-C', sourceDir, 'remote', 'add', 'origin', `${pin.upstreamRepo}.git`]);
  }
  if (git('rev-parse', 'HEAD').stdout?.trim() !== pin.upstreamCommit) {
    console.log(`Fetching ${pin.upstreamRepo} at ${pin.upstreamCommit} (${pin.upstreamTag})...`);
    run('git', ['-C', sourceDir, 'fetch', '--depth', '1', 'origin', pin.upstreamCommit]);
  }
  run('git', ['-C', sourceDir, 'checkout', '--quiet', '--force', '--detach', pin.upstreamCommit]);
  run('git', ['-C', sourceDir, 'clean', '-fdxq']);
  const actual = run('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { capture: true }).trim();
  if (actual !== pin.upstreamCommit) {
    throw new Error(`Checked out ${actual}, expected the pinned ${pin.upstreamCommit}.`);
  }
}

function buildVariant(variant, { vcvars, cmakeBin, ninjaDir, vulkanLibrary }) {
  // Kept between runs: Ninja rebuilds only what changed. --force starts from scratch.
  const buildDir = path.join(workRoot, variant);
  if (force) fs.rmSync(buildDir, { recursive: true, force: true });
  const vulkanArgs =
    variant === 'vulkan'
      ? [
          `-DVulkan_INCLUDE_DIR="${path.join(vulkanLibrary, 'include')}"`,
          `-DVulkan_LIBRARY="${path.join(vulkanLibrary, 'lib', 'vulkan-1.lib')}"`,
          `-DVulkan_GLSLC_EXECUTABLE="${path.join(vulkanLibrary, 'bin', 'glslc.exe')}"`,
          // ggml-vulkan also find_package()s SPIRV-Headers.
          `-DCMAKE_PREFIX_PATH="${vulkanLibrary}"`,
        ]
      : [];
  console.log(`Building the ${variant.toUpperCase()} variant (this can take a while)...`);
  return cmakeBuild({
    vcvars,
    cmakeBin,
    ninjaDir,
    sourceDir,
    buildDir,
    cmakeArgs: [...cmakeArgsRecord[variant], ...vulkanArgs],
    target: 'whisper-cli',
    binaryName: pin.binaryName,
    jobs,
    scriptPath: path.join(workRoot, `build-${variant}.cmd`),
    // glslc and its DLLs run during the build only.
    extraPath: variant === 'vulkan' ? [path.join(vulkanLibrary, 'bin')] : [],
  });
}

const vcvars = findVcvars();
const vcRuntime = findVcRuntime(vcvars);
const { cmakeBin, ninjaDir } = await prepareBuildTools(
  pin.buildTools,
  downloadsDir,
  path.join(workRoot, 'tools'),
);
const vulkanLibrary = await prepareVulkanSdk();
prepareSource();

const built = {};
for (const variant of WHISPER_VARIANTS) {
  built[variant] = buildVariant(variant, { vcvars, cmakeBin, ninjaDir, vulkanLibrary });
}

fs.rmSync(cacheDir, { recursive: true, force: true });
for (const variant of WHISPER_VARIANTS) {
  const variantDir = path.join(cacheDir, variant);
  fs.mkdirSync(variantDir, { recursive: true });
  fs.copyFileSync(built[variant], path.join(variantDir, pin.binaryName));
  for (const [dll, source] of Object.entries(vcRuntime)) {
    fs.copyFileSync(source, path.join(variantDir, dll));
  }
}
// whisper.cpp's MIT license also covers the ggml copy in its tree (ggml/ has no own LICENSE).
fs.copyFileSync(path.join(sourceDir, 'LICENSE'), path.join(cacheDir, 'WHISPER-CPP-LICENSE.txt'));
// whisper-cli decodes audio through examples/common-whisper.cpp, which compiles in miniaudio and
// stb_vorbis.
writeHeaderLicense(
  path.join(sourceDir, 'examples', 'miniaudio.h'),
  'This software is available as a choice of the following licenses',
  '*/',
  path.join(cacheDir, 'MINIAUDIO-LICENSE.txt'),
  'miniaudio (examples/miniaudio.h)',
);
writeHeaderLicense(
  path.join(sourceDir, 'examples', 'stb_vorbis.c'),
  'This software is available under 2 licenses',
  '*/',
  path.join(cacheDir, 'STB-VORBIS-LICENSE.txt'),
  'stb_vorbis (examples/stb_vorbis.c)',
);
// The Vulkan build compiles against the Khronos Vulkan headers (Apache-2.0 OR MIT; vulkan.hpp is
// header-only). Both license texts are carried.
for (const license of ['Apache-2.0', 'MIT']) {
  const source = path.join(
    vulkanInfo,
    'libvulkan-headers',
    'info',
    'licenses',
    'LICENSES',
    `${license}.txt`,
  );
  if (!fs.existsSync(source)) throw new Error(`The Vulkan headers package has no ${license} text.`);
  fs.copyFileSync(source, path.join(cacheDir, `VULKAN-HEADERS-LICENSE.${license}.txt`));
}

for (const variant of WHISPER_VARIANTS) {
  if (
    variant === 'vulkan' &&
    !fs.existsSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'vulkan-1.dll'))
  ) {
    console.warn('Skipping Vulkan startup on a host without the Vulkan loader.');
    continue;
  }
  isolatedStartupCheck(path.join(cacheDir, variant, pin.binaryName), ['--help'], ['--model']);
}

const metadata = writeWhisperMetadata(cacheDir, {
  target,
  pin,
  buildInputs,
  build: {
    builtAt: new Date().toISOString(),
    msvcVersion: msvcVersion(vcvars),
  },
});
const verified = verifyPreparedWhisper(cacheDir, { target, pin });
if (!verified.ok) {
  throw new Error(`The staged whisper.cpp runtime failed verification: ${verified.reason}`);
}

console.log(
  `Built whisper.cpp runtime ${pin.version} (${metadata.variants.join(', ')}) at ${cacheDir}`,
);
for (const [file, digest] of Object.entries(metadata.files)) console.log(`  ${digest}  ${file}`);
