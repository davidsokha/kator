/**
 * Isolated feasibility experiment (not production packaging): builds VoxCPM.cpp `voxcpm_tts`
 * and whisper.cpp `whisper-cli` for CPU, Vulkan and CUDA from the same sources and portable CPU
 * flags, then stages each variant as a self-contained folder under build/gpu-bench/dist/ so its
 * distribution size and runtime dependencies can be measured.
 *
 * Prerequisites (all outside Git):
 * - `node scripts/build-voxpocket-runtime.mjs` has run (pinned, patched VoxCPM.cpp checkout in
 *   build/vox/src, verified CMake/Ninja in build/vox/tools, and the shipped CPU build).
 * - A scoped Vulkan build environment in build/vk-env (see README.md): conda-forge shaderc 2026.5,
 *   libvulkan-headers 1.4.370.0 and libvulkan-loader 1.4.370.0 (import library only; binaries use
 *   the GPU driver's vulkan-1.dll at run time).
 * - Visual Studio 2022 C++ and CUDA Toolkit 13.x for the CUDA variants.
 *
 * `voxcpm-cuda` rebuilds the CUDA voxcpm_tts that was measured, with the flags the voice runtime
 * script used before production dropped its CUDA variant. `whisper-cuda124-official` fetches the
 * official whisper.cpp b5907 CUDA 12.4 release archive, checksum-verified.
 *
 * The persistent-worker experiment builds `voxcpm-server` (server-cpu|server-cuda|server-vulkan)
 * from a separate worktree of the same pinned commit with windows.patch plus server-ref.patch, so
 * the verified production checkout stays untouched.
 *
 *   node tools/benchmarks/gpu-backends/build.mjs [voxcpm-vulkan|voxcpm-cuda|whisper-*|server-* ...]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const build = (...parts) => path.join(repoRoot, 'build', ...parts);

// whisper.cpp release the ASR research measured and Kator pins (scripts/runtime-pins.mjs).
const WHISPER_REPO = 'https://github.com/ggml-org/whisper.cpp.git';
const WHISPER_TAG = 'b5907';

const PORTABLE = [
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
];
const VOXCPM_COMMON = [
  ...PORTABLE,
  '-DVOXCPM_NATIVE=OFF',
  '-DVOXCPM_BUILD_TESTS=OFF',
  '-DVOXCPM_BUILD_BENCHMARK=OFF',
  '-DVOXCPM_ENABLE_MP3=OFF',
  '-DVOXCPM_ENABLE_OPUS=OFF',
];
const WHISPER_COMMON = [
  ...PORTABLE,
  '-DWHISPER_BUILD_TESTS=OFF',
  '-DWHISPER_BUILD_EXAMPLES=ON',
  '-DWHISPER_BUILD_SERVER=OFF',
  '-DWHISPER_SDL2=OFF',
  '-DWHISPER_CURL=OFF',
];
// Exactly the measured CUDA voxcpm_tts configuration (scripts/build-voxpocket-runtime.mjs before
// production became CPU-only), so the existing build/vox/cuda tree is reused unchanged.
const VOXCPM_MEASURED_CUDA = [
  '-G',
  'Ninja',
  '-DCMAKE_BUILD_TYPE=Release',
  '-DBUILD_SHARED_LIBS=OFF',
  '-DVOXCPM_BUILD_TESTS=OFF',
  '-DVOXCPM_BUILD_BENCHMARK=OFF',
  '-DVOXCPM_ENABLE_MP3=OFF',
  '-DVOXCPM_ENABLE_OPUS=OFF',
  '-DGGML_CCACHE=OFF',
  '-DVOXCPM_NATIVE=OFF',
  '-DGGML_AVX=ON',
  '-DGGML_AVX2=ON',
  '-DGGML_FMA=ON',
  '-DGGML_F16C=ON',
  '-DGGML_BMI2=ON',
  '-DVOXCPM_CUDA=ON',
  '-DCMAKE_CUDA_ARCHITECTURES=75-real;80-real;86-real;89-real;120-real;120-virtual',
];
// Official whisper.cpp b5907 CUDA 12.4 build, as measured (bundles CUDA 12.4 runtime + cuBLAS).
const WHISPER_CUDA124 = {
  url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip',
  sha256: '34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039',
};
const VOXCPM_COMMIT = 'e5b89534e379c79b923c9969b79c3858d140bedb';
const CUDA_ARCHS =
  '-DCMAKE_CUDA_ARCHITECTURES=75-real;80-real;86-real;89-real;120-real;120-virtual';

function vulkanArgs() {
  const env = build('vk-env', 'Library');
  for (const required of ['bin/glslc.exe', 'lib/vulkan-1.lib', 'include/vulkan/vulkan.h']) {
    if (!fs.existsSync(path.join(env, required))) {
      throw new Error(
        `The scoped Vulkan build environment is missing ${required} (see README.md).`,
      );
    }
  }
  return [
    `-DVulkan_INCLUDE_DIR=${path.join(env, 'include')}`,
    `-DVulkan_LIBRARY=${path.join(env, 'lib', 'vulkan-1.lib')}`,
    `-DVulkan_GLSLC_EXECUTABLE=${path.join(env, 'bin', 'glslc.exe')}`,
    // whisper.cpp b5907's ggml-vulkan also find_package()s SPIRV-Headers.
    `-DCMAKE_PREFIX_PATH=${env}`,
  ];
}

const TARGETS = {
  'voxcpm-vulkan': {
    source: () => build('vox', 'src'),
    buildDir: build('vox', 'vulkan'),
    args: () => [...VOXCPM_COMMON, '-DVOXCPM_VULKAN=ON', ...vulkanArgs()],
    target: 'voxcpm_tts',
    exe: 'voxcpm_tts.exe',
    extraDlls: [],
  },
  'voxcpm-cuda': {
    source: () => build('vox', 'src'),
    buildDir: build('vox', 'cuda'),
    args: () => VOXCPM_MEASURED_CUDA,
    target: 'voxcpm_tts',
    exe: 'voxcpm_tts.exe',
    extraDlls: ['cublas64_13.dll', 'cublasLt64_13.dll'],
  },
  'whisper-cpu': {
    source: whisperSource,
    buildDir: build('wsp', 'cpu'),
    args: () => [...WHISPER_COMMON],
    target: 'whisper-cli',
    exe: 'whisper-cli.exe',
    extraDlls: [],
  },
  'whisper-vulkan': {
    source: whisperSource,
    buildDir: build('wsp', 'vulkan'),
    args: () => [...WHISPER_COMMON, '-DGGML_VULKAN=ON', ...vulkanArgs()],
    target: 'whisper-cli',
    exe: 'whisper-cli.exe',
    extraDlls: [],
  },
  'whisper-cuda': {
    source: whisperSource,
    buildDir: build('wsp', 'cuda'),
    args: () => [...WHISPER_COMMON, '-DGGML_CUDA=ON', CUDA_ARCHS],
    target: 'whisper-cli',
    exe: 'whisper-cli.exe',
    extraDlls: ['cublas64_13.dll', 'cublasLt64_13.dll'],
  },
  'server-cpu': {
    source: serverSource,
    buildDir: build('gpu-bench', 'server-build', 'cpu'),
    args: () => [...VOXCPM_COMMON, '-DVOXCPM_CUDA=OFF'],
    target: 'voxcpm-server',
    exe: 'voxcpm-server.exe',
    extraDlls: [],
  },
  'server-vulkan': {
    source: serverSource,
    buildDir: build('gpu-bench', 'server-build', 'vulkan'),
    args: () => [...VOXCPM_COMMON, '-DVOXCPM_VULKAN=ON', ...vulkanArgs()],
    target: 'voxcpm-server',
    exe: 'voxcpm-server.exe',
    extraDlls: [],
  },
  'server-cuda': {
    source: serverSource,
    buildDir: build('gpu-bench', 'server-build', 'cuda'),
    args: () => [...VOXCPM_COMMON, '-DVOXCPM_CUDA=ON', CUDA_ARCHS],
    target: 'voxcpm-server',
    exe: 'voxcpm-server.exe',
    extraDlls: ['cublas64_13.dll', 'cublasLt64_13.dll'],
  },
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)})`);
  }
  return result.stdout ?? '';
}

function whisperSource() {
  const dir = build('wsp', 'src');
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(dir, { recursive: true });
    run('git', ['-C', dir, 'init', '--quiet']);
    run('git', ['-C', dir, 'remote', 'add', 'origin', WHISPER_REPO]);
    run('git', ['-C', dir, 'fetch', '--depth', '1', 'origin', 'tag', WHISPER_TAG]);
    run('git', ['-C', dir, 'checkout', '--quiet', '--detach', WHISPER_TAG]);
  }
  const head = run('git', ['-C', dir, 'rev-parse', 'HEAD'], { capture: true }).trim();
  const tagged = run('git', ['-C', dir, 'rev-list', '-n', '1', WHISPER_TAG], {
    capture: true,
  }).trim();
  if (head !== tagged) throw new Error(`whisper.cpp checkout ${head} is not tag ${WHISPER_TAG}.`);
  return dir;
}

/** Pinned VoxCPM.cpp + windows.patch + server-ref.patch, as a worktree of build/vox/src. */
function serverSource() {
  const dir = build('gpu-bench', 'server-src');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const patches = [
    path.join(repoRoot, 'tools', 'benchmarks', 'voxpocket', 'windows.patch'),
    path.join(here, 'server-ref.patch'),
  ];
  if (!fs.existsSync(path.join(dir, '.git'))) {
    run('git', ['-C', build('vox', 'src'), 'worktree', 'add', '--detach', dir, VOXCPM_COMMIT]);
    for (const patch of patches) run('git', ['-C', dir, 'apply', patch]);
  }
  const head = run('git', ['-C', dir, 'rev-parse', 'HEAD'], { capture: true }).trim();
  if (head !== VOXCPM_COMMIT) throw new Error(`server checkout ${head} is not ${VOXCPM_COMMIT}.`);
  for (const patch of patches) run('git', ['-C', dir, 'apply', '--reverse', '--check', patch]);
  return dir;
}

function findVcvars() {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  const installPath = run(vswhere, ['-latest', '-property', 'installationPath'], {
    capture: true,
  }).trim();
  return path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
}

function toolDirs() {
  const tools = build('vox', 'tools');
  const cmake = fs
    .readdirSync(tools)
    .filter((name) => name.startsWith('cmake-'))
    .map((name) => path.join(tools, name, fs.readdirSync(path.join(tools, name))[0], 'bin'))
    .find((dir) => fs.existsSync(path.join(dir, 'cmake.exe')));
  const ninja = fs
    .readdirSync(tools)
    .filter((name) => name.startsWith('ninja-'))
    .map((name) => path.join(tools, name))
    .find((dir) => fs.existsSync(path.join(dir, 'ninja.exe')));
  if (!cmake || !ninja) {
    throw new Error(
      'Run "node scripts/build-voxpocket-runtime.mjs" first for the verified CMake/Ninja.',
    );
  }
  return { cmake, ninja };
}

function findFile(dir, name, depth = 4) {
  if (depth < 0 || !fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
    if (entry.isDirectory()) {
      const found = findFile(full, name, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

/** App-local VC++ runtime from Visual Studio's redistributable folder. */
function vcRuntime(vcvars) {
  const redist = run(
    'cmd.exe',
    ['/d', '/v:on', '/s', '/c', `"call "${vcvars}" >nul && echo !VCToolsRedistDir!"`],
    { capture: true, windowsVerbatimArguments: true },
  )
    .trim()
    .split(/\r?\n/)
    .pop();
  return ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll'].map((dll) => {
    const found = findFile(path.join(redist, 'x64'), dll, 2);
    if (!found) throw new Error(`Missing ${dll} in ${redist}`);
    return found;
  });
}

/** Downloads and checksum-verifies the official CUDA 12.4 archive, then stages its bin folder. */
async function stageWhisperCuda124() {
  const dist = build('gpu-bench', 'dist', 'whisper-cuda124-official');
  const archive = build('gpu-bench', 'downloads', path.basename(WHISPER_CUDA124.url));
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  const digest = () => createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if (!fs.existsSync(archive) || digest() !== WHISPER_CUDA124.sha256) {
    console.log(`== Downloading ${WHISPER_CUDA124.url}`);
    const response = await fetch(WHISPER_CUDA124.url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`Download failed (${String(response.status)})`);
    fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
  }
  if (digest() !== WHISPER_CUDA124.sha256) {
    fs.rmSync(archive, { force: true });
    throw new Error('The whisper.cpp CUDA 12.4 archive does not match its pinned SHA-256.');
  }
  const extract = build('gpu-bench', 'downloads', 'whisper-cuda124-extract');
  fs.rmSync(extract, { recursive: true, force: true });
  fs.mkdirSync(extract, { recursive: true });
  // Windows' bsdtar reads zip; a GNU tar earlier on PATH (Git Bash) would treat E: as a host.
  const tar = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
  run(tar, ['-xf', archive, '-C', extract]);
  const cli = findFile(extract, 'whisper-cli.exe');
  if (!cli) throw new Error('whisper-cli.exe is missing from the archive.');
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  for (const name of fs.readdirSync(path.dirname(cli))) {
    if (name.toLowerCase() === 'whisper-cli.exe' || name.toLowerCase().endsWith('.dll')) {
      fs.copyFileSync(path.join(path.dirname(cli), name), path.join(dist, name));
    }
  }
  fs.rmSync(extract, { recursive: true, force: true });
  console.log(`== whisper-cuda124-official staged at ${dist}`);
}

const names = process.argv.slice(2);
if (names.length === 0) names.push(...Object.keys(TARGETS), 'whisper-cuda124-official');
if (names.includes('whisper-cuda124-official')) {
  await stageWhisperCuda124();
  names.splice(names.indexOf('whisper-cuda124-official'), 1);
}
const vcvars = findVcvars();
const { cmake, ninja } = toolDirs();
const jobs = Math.min(8, os.availableParallelism());
const jsonSource = build('vox', 'json', 'json');

for (const name of names) {
  const spec = TARGETS[name];
  if (!spec)
    throw new Error(`Unknown target ${name}; choose from ${Object.keys(TARGETS).join(', ')}`);
  const source = spec.source();
  const extra =
    name.startsWith('voxcpm') || name.startsWith('server')
      ? [`-DFETCHCONTENT_SOURCE_DIR_JSON="${jsonSource}"`, '-DFETCHCONTENT_FULLY_DISCONNECTED=ON']
      : [];
  const script = [
    '@echo off',
    `call "${vcvars}" >nul || exit /b 1`,
    `set "PATH=${cmake};${ninja};%PATH%"`,
    `cmake -S "${source}" -B "${spec.buildDir}" ${[...spec.args(), ...extra].join(' ')} || exit /b 1`,
    `cmake --build "${spec.buildDir}" --target ${spec.target} -j ${String(jobs)} || exit /b 1`,
  ].join('\r\n');
  const scriptPath = build('gpu-bench', `build-${name}.cmd`);
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
  fs.writeFileSync(scriptPath, `${script}\r\n`);
  console.log(`== Building ${name}`);
  const started = Date.now();
  run('cmd.exe', ['/d', '/s', '/c', `"${scriptPath}"`], { windowsVerbatimArguments: true });
  const exe = findFile(spec.buildDir, spec.exe);
  if (!exe) throw new Error(`${name} did not produce ${spec.exe}`);

  const dist = build('gpu-bench', 'dist', name);
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });
  fs.copyFileSync(exe, path.join(dist, spec.exe));
  for (const dll of vcRuntime(vcvars)) fs.copyFileSync(dll, path.join(dist, path.basename(dll)));
  for (const dll of spec.extraDlls) {
    const cuda = process.env['CUDA_PATH'];
    const found = [path.join(cuda, 'bin', 'x64', dll), path.join(cuda, 'bin', dll)].find((p) =>
      fs.existsSync(p),
    );
    if (!found) throw new Error(`${dll} not found under CUDA_PATH`);
    fs.copyFileSync(found, path.join(dist, dll));
  }
  console.log(`== ${name} staged at ${dist} in ${Math.round((Date.now() - started) / 1000)}s`);
}
