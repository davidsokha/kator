/**
 * Builds the native VoxPocket TTS runtime (VoxCPM.cpp `voxcpm_tts`) from its pinned upstream
 * commit plus Kator's reviewed Windows patch, with a private pipe protocol for CPU, Vulkan and
 * CUDA.
 *
 * Every download (CMake, Ninja, nlohmann/json) is verified against `runtime-pins.mjs`; the patch
 * is verified against its pinned digest; the upstream checkout is verified to be the pinned
 * commit. Output goes to `build/runtime-deps/<target>/tools/voxpocket/<version>-<inputs hash>/`
 * with a metadata file recording every staged file's SHA-256, which packaging re-verifies.
 *
 * Requirements (Windows x64): Visual Studio 2022 with the C++ workload, Git, and the NVIDIA CUDA
 * Toolkit 13.x (CUDA_PATH). `--without-cuda` builds only CPU and Vulkan on machines without it.
 *
 *   node scripts/build-voxpocket-runtime.mjs [--force] [--jobs N] [--without-cuda]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findPreparedVoxpocket,
  sha256File,
  verifyPreparedVoxpocket,
  voxpocketBuildInputs,
  voxpocketCacheDirectory,
  writeVoxpocketMetadata,
} from './runtime-cache.mjs';
import {
  cmakeBuild,
  findCudaToolkit,
  findVcRuntime,
  findVcvars,
  isolatedStartupCheck,
  msvcVersion,
  prepareBuildTools,
  run,
  systemTar,
  writeHeaderLicense,
} from './native-build.mjs';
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
  throw new Error(`The VoxPocket runtime build is only defined for win32-x64, not ${target}.`);
}
const pin = RUNTIME_TARGETS[target].voxpocketRuntime;
const force = args.includes('--force');
const cudaToolkit = args.includes('--without-cuda') ? null : findCudaToolkit();
const jobs = Number(argValue('--jobs', String(Math.min(8, os.availableParallelism()))));

const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const downloadsDir = path.join(cacheRoot, '_downloads');
// Short paths: MSVC still trips over long Windows paths in deep CMake trees.
const workRoot = path.join(repoRoot, 'build', 'vox');
const sourceDir = path.join(workRoot, 'src');

/** Portable CPU code, no optional codecs. Each variant adds its own backend. */
const COMMON_CMAKE_ARGS = [
  '-G',
  'Ninja',
  '-DCMAKE_BUILD_TYPE=Release',
  '-DBUILD_SHARED_LIBS=OFF',
  '-DVOXCPM_BUILD_TESTS=OFF',
  '-DVOXCPM_BUILD_BENCHMARK=OFF',
  '-DVOXCPM_ENABLE_MP3=OFF',
  '-DVOXCPM_ENABLE_OPUS=OFF',
  '-DGGML_CCACHE=OFF',
  // The research build used the build machine's own CPU features; a shipped build must not.
  '-DVOXCPM_NATIVE=OFF',
  '-DGGML_AVX=ON',
  '-DGGML_AVX2=ON',
  '-DGGML_FMA=ON',
  '-DGGML_F16C=ON',
  '-DGGML_BMI2=ON',
];
const vulkanEnv = path.join(workRoot, 'vulkan-sdk');
const vulkanInfo = path.join(workRoot, 'vulkan-info');
async function prepareVulkanSdk() {
  for (const dir of [vulkanEnv, vulkanInfo]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const unpackDir = path.join(workRoot, 'vulkan-unpack');
  for (const tool of RUNTIME_TARGETS[target].whisperRuntime.vulkanBuildTools) {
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
const variants = ['cpu', 'vulkan', ...(cudaToolkit ? ['cuda'] : [])];
const cmakeArgsRecord = {
  cpu: [...COMMON_CMAKE_ARGS, '-DVOXCPM_CUDA=OFF'],
  vulkan: [...COMMON_CMAKE_ARGS, '-DVOXCPM_CUDA=OFF', '-DVOXCPM_VULKAN=ON'],
  ...(cudaToolkit
    ? {
        // GTX 16 and RTX 20 series through RTX 50 series, plus PTX for newer GPUs.
        cuda: [
          ...COMMON_CMAKE_ARGS,
          '-DVOXCPM_CUDA=ON',
          '-DCMAKE_CUDA_ARCHITECTURES=75-real;80-real;86-real;89-real;120-real;120-virtual',
        ],
      }
    : {}),
};
const buildInputs = voxpocketBuildInputs(pin, cmakeArgsRecord, cudaToolkit);
const cacheDir = voxpocketCacheDirectory(cacheRoot, pin, buildInputs);

async function prepareJsonSource() {
  const archive = await ensureVerifiedArchive(
    pin.jsonTarball,
    downloadsDir,
    'nlohmann/json',
    false,
  );
  const jsonRoot = path.join(workRoot, 'json');
  const jsonSource = path.join(jsonRoot, 'json');
  if (!fs.existsSync(path.join(jsonSource, 'CMakeLists.txt'))) {
    fs.rmSync(jsonRoot, { recursive: true, force: true });
    fs.mkdirSync(jsonRoot, { recursive: true });
    run(systemTar(), ['-xf', archive, '-C', jsonRoot]);
  }
  if (!fs.existsSync(path.join(jsonSource, 'CMakeLists.txt'))) {
    throw new Error('The verified nlohmann/json archive did not contain json/CMakeLists.txt.');
  }
  return jsonSource;
}

function prepareSource() {
  const patchPath = path.join(repoRoot, ...pin.patchRelativePath.split('/'));
  const patchSha = sha256File(patchPath);
  if (patchSha !== pin.patchSha256) {
    throw new Error(
      `The VoxPocket Windows patch changed: expected ${pin.patchSha256}, got ${patchSha}.`,
    );
  }
  // Reuse a checkout that is already exactly the pinned commit plus the patch, so a rerun only
  // rebuilds what changed.
  if (fs.existsSync(path.join(sourceDir, '.git'))) {
    const head = spawnSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
    const patched = spawnSync('git', ['-C', sourceDir, 'apply', '--reverse', '--check', patchPath]);
    const untracked = spawnSync(
      'git',
      ['-C', sourceDir, 'ls-files', '--others', '--exclude-standard'],
      {
        encoding: 'utf8',
      },
    );
    if (
      head.stdout?.trim() === pin.upstreamCommit &&
      patched.status === 0 &&
      !untracked.stdout?.trim()
    ) {
      console.log('Reusing the pinned, patched VoxCPM.cpp checkout.');
      return;
    }
  }
  if (!fs.existsSync(path.join(sourceDir, '.git'))) {
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.mkdirSync(sourceDir, { recursive: true });
    run('git', ['-C', sourceDir, 'init', '--quiet']);
    run('git', ['-C', sourceDir, 'remote', 'add', 'origin', pin.upstreamRepo]);
  }
  const head = spawnSync('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (head.stdout?.trim() !== pin.upstreamCommit) {
    console.log(`Fetching ${pin.upstreamRepo} at ${pin.upstreamCommit}...`);
    run('git', ['-C', sourceDir, 'fetch', '--depth', '1', 'origin', pin.upstreamCommit]);
  }
  // Always start from the pristine pinned commit, then apply exactly the reviewed patch.
  run('git', ['-C', sourceDir, 'checkout', '--quiet', '--force', '--detach', pin.upstreamCommit]);
  run('git', ['-C', sourceDir, 'clean', '-fdxq']);
  if (fs.existsSync(path.join(sourceDir, '.gitmodules'))) {
    run('git', ['-C', sourceDir, 'submodule', 'update', '--init', '--recursive', '--depth', '1']);
  }
  const actual = run('git', ['-C', sourceDir, 'rev-parse', 'HEAD'], { capture: true }).trim();
  if (actual !== pin.upstreamCommit) {
    throw new Error(`Checked out ${actual}, expected the pinned ${pin.upstreamCommit}.`);
  }
  run('git', ['-C', sourceDir, 'apply', '--check', patchPath]);
  run('git', ['-C', sourceDir, 'apply', patchPath]);
}

function buildVariant(variant, { vcvars, cmakeBin, ninjaDir, jsonSource }) {
  // Kept between runs: Ninja rebuilds only what changed. --force starts from scratch.
  const buildDir = path.join(workRoot, variant);
  if (force) fs.rmSync(buildDir, { recursive: true, force: true });
  console.log(`Building the ${variant.toUpperCase()} variant (this can take a while)...`);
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
  return cmakeBuild({
    extraPath:
      variant === 'vulkan'
        ? [path.join(vulkanLibrary, 'bin')]
        : variant === 'cuda'
          ? [path.join(cudaToolkit.root, 'bin')]
          : [],
    vcvars,
    cmakeBin,
    ninjaDir,
    sourceDir,
    buildDir,
    cmakeArgs: [
      ...cmakeArgsRecord[variant],
      ...vulkanArgs,
      `-DFETCHCONTENT_SOURCE_DIR_JSON="${jsonSource}"`,
      '-DFETCHCONTENT_FULLY_DISCONNECTED=ON',
    ],
    target: 'voxcpm_tts',
    binaryName: pin.binaryName,
    jobs,
    scriptPath: path.join(workRoot, `build-${variant}.cmd`),
  });
}

/** Runs `--help` with a System32-only PATH, so the staged DLLs must be self-sufficient. */
function smokeTest(exe) {
  isolatedStartupCheck(exe, ['--help'], ['--model-path', '--inference-timesteps']);
}

/** Notices every build must carry; an older staging without them is rebuilt. */
const REQUIRED_NOTICES = [
  ...pin.licenseFiles.map(([, stagedName]) => stagedName),
  'GGML-LICENSE.txt',
  'NLOHMANN-JSON-LICENSE.MIT.txt',
  'MINIAUDIO-LICENSE.txt',
  ...(cudaToolkit ? ['NVIDIA-CUDA-LICENSE.txt'] : []),
];
const existing = findPreparedVoxpocket(cacheRoot, { target, pin });
if (
  !force &&
  existing &&
  existing.cacheDir === path.resolve(cacheDir) &&
  REQUIRED_NOTICES.every((file) => existing.metadata.files[file])
) {
  console.log(`VoxPocket runtime ${pin.version} is already built and verified: ${cacheDir}`);
  process.exit(0);
}

const vcvars = findVcvars();
const vcRuntime = findVcRuntime(vcvars);
const { cmakeBin, ninjaDir } = await prepareBuildTools(
  pin.buildTools,
  downloadsDir,
  path.join(workRoot, 'tools'),
);
const vulkanLibrary = await prepareVulkanSdk();
const jsonSource = await prepareJsonSource();
prepareSource();

const built = {};
for (const variant of variants) {
  built[variant] = buildVariant(variant, { vcvars, cmakeBin, ninjaDir, jsonSource });
}

fs.rmSync(cacheDir, { recursive: true, force: true });
for (const variant of variants) {
  const variantDir = path.join(cacheDir, variant);
  fs.mkdirSync(variantDir, { recursive: true });
  fs.copyFileSync(built[variant], path.join(variantDir, pin.binaryName));
  for (const [dll, source] of Object.entries(vcRuntime)) {
    fs.copyFileSync(source, path.join(variantDir, dll));
  }
}
if (cudaToolkit) {
  // The CUDA runtime is linked statically; only cuBLAS is loaded as a DLL. Both files are
  // distributable under Attachment A of the CUDA Toolkit EULA, which ships beside them.
  for (const [dll, source] of Object.entries(cudaToolkit.dlls)) {
    fs.copyFileSync(source, path.join(cacheDir, 'cuda', dll));
  }
  fs.copyFileSync(cudaToolkit.eula, path.join(cacheDir, 'NVIDIA-CUDA-LICENSE.txt'));
}
for (const [sourceRelative, stagedName] of pin.licenseFiles) {
  fs.copyFileSync(
    path.join(repoRoot, ...sourceRelative.split('/')),
    path.join(cacheDir, stagedName),
  );
}
// Licenses of the code compiled into voxcpm_tts (docs/research/voxpocket-khmer/license-review.md).
// cpp-httplib is only used by the upstream server example, which is not built.
fs.copyFileSync(
  path.join(sourceDir, 'third_party', 'ggml', 'LICENSE'),
  path.join(cacheDir, 'GGML-LICENSE.txt'),
);
fs.copyFileSync(
  path.join(jsonSource, 'LICENSE.MIT'),
  path.join(cacheDir, 'NLOHMANN-JSON-LICENSE.MIT.txt'),
);
writeHeaderLicense(
  path.join(sourceDir, 'third_party', 'miniaudio', 'miniaudio.h'),
  'This software is available as a choice of the following licenses',
  '*/',
  path.join(cacheDir, 'MINIAUDIO-LICENSE.txt'),
  'miniaudio (third_party/miniaudio/miniaudio.h)',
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
fs.writeFileSync(path.join(cacheDir, 'pipe-v1'), '1');
for (const variant of variants) {
  if (
    variant === 'vulkan' &&
    !fs.existsSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'vulkan-1.dll'))
  ) {
    console.warn('Skipping Vulkan startup on a host without the Vulkan loader.');
    continue;
  }
  smokeTest(path.join(cacheDir, variant, pin.binaryName));
}

const metadata = writeVoxpocketMetadata(cacheDir, {
  target,
  pin,
  buildInputs,
  build: {
    builtAt: new Date().toISOString(),
    msvcVersion: msvcVersion(vcvars),
    ...(cudaToolkit ? { cudaToolkitVersion: cudaToolkit.version } : {}),
  },
});
const verified = verifyPreparedVoxpocket(cacheDir, { target, pin });
if (!verified.ok)
  throw new Error(`The staged VoxPocket runtime failed verification: ${verified.reason}`);

console.log(
  `Built VoxPocket runtime ${pin.version} (${metadata.variants.join(', ')}) at ${cacheDir}`,
);
for (const [file, digest] of Object.entries(metadata.files)) console.log(`  ${digest}  ${file}`);
