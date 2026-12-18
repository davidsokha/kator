/**
 * Builds the native VoxPocket TTS runtime (VoxCPM.cpp `voxcpm_tts`) from its pinned upstream
 * commit plus Kator's reviewed Windows patch, as a portable CPU build in `cpu/` that runs on any
 * x64 CPU with AVX2 (2013+) and needs no GPU libraries. GPU acceleration is not shipped yet; the
 * CPU, Vulkan and CUDA evaluation is in docs/research/gpu-backends/.
 *
 * Every download (CMake, Ninja, nlohmann/json) is verified against `runtime-pins.mjs`; the patch
 * is verified against its pinned digest; the upstream checkout is verified to be the pinned
 * commit. Output goes to `build/runtime-deps/<target>/tools/voxpocket/<version>-<inputs hash>/`
 * with a metadata file recording every staged file's SHA-256, which packaging re-verifies.
 *
 * Requirements (Windows x64): Visual Studio 2022 with the C++ workload, and Git.
 *
 *   node scripts/build-voxpocket-runtime.mjs [--force] [--jobs N]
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
import { ensureVerifiedArchive, extractZip, findFile } from './runtime-download.mjs';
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
const jobs = Number(argValue('--jobs', String(Math.min(8, os.availableParallelism()))));

const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const downloadsDir = path.join(cacheRoot, '_downloads');
// Short paths: MSVC still trips over long Windows paths in deep CMake trees.
const workRoot = path.join(repoRoot, 'build', 'vox');
const sourceDir = path.join(workRoot, 'src');

/** Portable CPU code, only the CLI, no optional codecs, no GPU backend. */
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
  '-DVOXCPM_CUDA=OFF',
];
const variants = ['cpu'];
const cmakeArgsRecord = { cpu: COMMON_CMAKE_ARGS };
const buildInputs = voxpocketBuildInputs(pin, cmakeArgsRecord);
const cacheDir = voxpocketCacheDirectory(cacheRoot, pin, buildInputs);

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    stdio: options.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    const detail = options.capture ? `\n${result.stdout ?? ''}${result.stderr ?? ''}` : '';
    throw new Error(
      `${command} ${commandArgs.join(' ')} failed (${String(result.status)})${detail}`,
    );
  }
  return result.stdout ?? '';
}

function findVcvars() {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe',
  );
  if (fs.existsSync(vswhere)) {
    const installPath = run(
      vswhere,
      [
        '-latest',
        '-products',
        '*',
        '-requires',
        'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property',
        'installationPath',
      ],
      { capture: true },
    ).trim();
    const vcvars = path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
    if (installPath && fs.existsSync(vcvars)) return vcvars;
  }
  throw new Error('Visual Studio 2022 with the C++ workload is required (vcvars64.bat not found).');
}

/** App-local Visual C++ runtime DLLs (Microsoft permits redistributing the VC\Redist files). */
const VC_RUNTIME_DLLS = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcomp140.dll'];

function findVcRuntime(vcvars) {
  const redistDir = run(
    'cmd.exe',
    // Delayed expansion: %VAR% would expand before vcvars64 has set it.
    ['/d', '/v:on', '/s', '/c', `"call "${vcvars}" >nul && echo !VCToolsRedistDir!"`],
    { capture: true, windowsVerbatimArguments: true },
  )
    .trim()
    .split(/\r?\n/)
    .pop();
  const dlls = {};
  for (const dll of VC_RUNTIME_DLLS) {
    const found = redistDir
      ? findFile(path.join(redistDir, 'x64'), (name) => name.toLowerCase() === dll, 2, 0)
      : null;
    if (!found)
      throw new Error(
        `Visual Studio's redistributable ${dll} was not found under ${String(redistDir)}.`,
      );
    dlls[dll] = found;
  }
  return dlls;
}

async function prepareBuildTools() {
  const { cmake, ninja } = pin.buildTools;
  const toolsDir = path.join(workRoot, 'tools');
  const cmakeArchive = await ensureVerifiedArchive(cmake, downloadsDir, 'CMake', false);
  const ninjaArchive = await ensureVerifiedArchive(ninja, downloadsDir, 'Ninja', false);
  const cmakeDir = path.join(toolsDir, `cmake-${cmake.version}`);
  const ninjaDir = path.join(toolsDir, `ninja-${ninja.version}`);
  if (!fs.existsSync(cmakeDir) || !findFile(cmakeDir, (name) => name === 'cmake.exe', 3, 0)) {
    extractZip(cmakeArchive, cmakeDir);
  }
  if (!fs.existsSync(path.join(ninjaDir, 'ninja.exe'))) extractZip(ninjaArchive, ninjaDir);
  const cmakeExe = findFile(cmakeDir, (name) => name === 'cmake.exe', 3, 0);
  if (!cmakeExe) throw new Error('cmake.exe is missing from the verified CMake archive.');
  return { cmakeBin: path.dirname(cmakeExe), ninjaDir };
}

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
    run('tar', ['-xf', archive, '-C', jsonRoot]);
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
  const quote = (value) => `"${value}"`;
  const configure = [
    'cmake',
    '-S',
    quote(sourceDir),
    '-B',
    quote(buildDir),
    ...cmakeArgsRecord[variant],
    `-DFETCHCONTENT_SOURCE_DIR_JSON=${quote(jsonSource)}`,
    '-DFETCHCONTENT_FULLY_DISCONNECTED=ON',
  ].join(' ');
  const script = [
    '@echo off',
    `call ${quote(vcvars)} >nul || exit /b 1`,
    `set "PATH=${cmakeBin};${ninjaDir};%PATH%"`,
    `${configure} || exit /b 1`,
    `cmake --build ${quote(buildDir)} --target voxcpm_tts -j ${String(jobs)} || exit /b 1`,
  ].join('\r\n');
  const scriptPath = path.join(workRoot, `build-${variant}.cmd`);
  fs.writeFileSync(scriptPath, `${script}\r\n`);
  console.log(`Building the ${variant.toUpperCase()} variant (this can take a while)...`);
  run('cmd.exe', ['/d', '/s', '/c', quote(scriptPath)], { windowsVerbatimArguments: true });
  const exe = findFile(buildDir, (name) => name === pin.binaryName, 4, 0);
  if (!exe) throw new Error(`The ${variant} build did not produce ${pin.binaryName}.`);
  return exe;
}

/** Runs `--help` with a System32-only PATH, so the staged DLLs must be self-sufficient. */
function smokeTest(exe) {
  const isolatedPath = [path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32')].join(
    ';',
  );
  const result = spawnSync(exe, ['--help'], {
    encoding: 'utf8',
    env: { SystemRoot: process.env['SystemRoot'], PATH: isolatedPath },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (!output.includes('--model-path') || !output.includes('--inference-timesteps')) {
    throw new Error(
      `${exe} did not start with only its staged files (status ${String(result.status)}): ${output.slice(0, 400)}`,
    );
  }
}

/** Notices every build must carry; an older staging without them is rebuilt. */
const REQUIRED_NOTICES = [
  ...pin.licenseFiles.map(([, stagedName]) => stagedName),
  'GGML-LICENSE.txt',
  'NLOHMANN-JSON-LICENSE.MIT.txt',
  'MINIAUDIO-LICENSE.txt',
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
const { cmakeBin, ninjaDir } = await prepareBuildTools();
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
{
  const header = fs.readFileSync(
    path.join(sourceDir, 'third_party', 'miniaudio', 'miniaudio.h'),
    'utf8',
  );
  const start = header.lastIndexOf(
    'This software is available as a choice of the following licenses',
  );
  const end = header.indexOf('*/', start);
  if (start < 0 || end < 0) throw new Error('Could not find the license block in miniaudio.h.');
  fs.writeFileSync(
    path.join(cacheDir, 'MINIAUDIO-LICENSE.txt'),
    `miniaudio (third_party/miniaudio/miniaudio.h), license block copied verbatim:\n\n${header.slice(start, end).trimEnd()}\n`,
  );
}

for (const variant of variants) smokeTest(path.join(cacheDir, variant, pin.binaryName));

const msvc = /Version ([0-9.]+)/.exec(
  spawnSync('cmd.exe', ['/d', '/s', '/c', `"call "${vcvars}" >nul && cl"`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
  }).stderr ?? '',
);
const metadata = writeVoxpocketMetadata(cacheDir, {
  target,
  pin,
  buildInputs,
  build: {
    builtAt: new Date().toISOString(),
    msvcVersion: msvc?.[1] ?? 'unknown',
  },
});
const verified = verifyPreparedVoxpocket(cacheDir, { target, pin });
if (!verified.ok)
  throw new Error(`The staged VoxPocket runtime failed verification: ${verified.reason}`);

console.log(
  `Built VoxPocket runtime ${pin.version} (${metadata.variants.join(', ')}) at ${cacheDir}`,
);
for (const [file, digest] of Object.entries(metadata.files)) console.log(`  ${digest}  ${file}`);
