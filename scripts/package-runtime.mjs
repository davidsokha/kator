import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  copyGitRuntime,
  findPreparedCrispasr,
  findPreparedVoxpocket,
  withoutCudaVariant,
  findPreparedWhisper,
  sha256File,
  toolCacheDirectory,
  TOOL_METADATA_FILE,
  verifyPreparedTool,
} from './runtime-cache.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';
import { RUST_PROGRAMS_DIR, reuseRustProgram } from './rust-programs.mjs';
import { resetStagingDirectory, validateStagingTarget } from './runtime-staging.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function requireFile(filePath, hint) {
  if (!fs.existsSync(filePath)) throw new Error(`${hint}: ${filePath}`);
}

function copyInto(source, destination) {
  if (!fs.existsSync(source)) throw new Error(`Missing build input: ${source}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

function copyPreparedTool(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    filter: (candidate) => path.basename(candidate) !== TOOL_METADATA_FILE,
  });
}

const workspaceVersions = Object.fromEntries(
  ['contracts', 'kator-core'].map((directory) => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages', directory, 'package.json'), 'utf8'),
    );
    return [manifest.name, manifest.version];
  }),
);

function copyRuntimePackageJson(source, destination) {
  const manifest = JSON.parse(fs.readFileSync(source, 'utf8'));
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!manifest[field]) continue;
    for (const [name, version] of Object.entries(manifest[field])) {
      if (typeof version === 'string' && version.startsWith('workspace:')) {
        manifest[field][name] = workspaceVersions[name] ?? manifest.version;
      }
    }
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, `${JSON.stringify(manifest, null, 2)}\n`);
}

const target = argValue(
  '--target',
  process.env['KATOR_RUNTIME_TARGET'] ?? `${process.platform}-${process.arch}`,
);
const outDir = path.resolve(argValue('--out', path.join(repoRoot, 'build', 'runtime')));
const allowMissingTools = args.includes('--allow-missing-tools');
/** Leaves the CUDA voice worker out; users can install it later as a separate package. */
const withoutCuda = args.includes('--without-cuda');
const ffmpegDirArg = argValue('--ffmpeg-dir', '');
const voxpocketBinArg = argValue('--voxpocket-bin', process.env['KATOR_VOXPOCKET_BINARY'] ?? '');
const sherpaDllArg = argValue('--sherpa-dll', process.env['KATOR_SHERPA_ONNX_DLL'] ?? '');
const pins = RUNTIME_TARGETS[target];

// Refuse unsafe or unrelated targets before touching build inputs or deleting anything.
validateStagingTarget(outDir, repoRoot);

requireFile(
  path.join(repoRoot, 'apps', 'web', 'dist', 'index.html'),
  'Build the web workspace first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'apps', 'server', 'dist', 'kator.js'),
  'Build the server workspace first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'packages', 'contracts', 'dist', 'index.js'),
  'Build @kator/contracts first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'packages', 'kator-core', 'dist', 'index.js'),
  'Build @kator/core first with "pnpm build"',
);

resetStagingDirectory(outDir, repoRoot, target);

// Mirror the workspace layout so the server's relative asset, font and web-root lookups work
// unchanged without pnpm symlinks, Vite or the source tree.
copyInto(
  path.join(repoRoot, 'apps', 'server', 'dist'),
  path.join(outDir, 'apps', 'server', 'dist'),
);
copyInto(
  path.join(repoRoot, 'apps', 'server', 'assets'),
  path.join(outDir, 'apps', 'server', 'assets'),
);
copyRuntimePackageJson(
  path.join(repoRoot, 'apps', 'server', 'package.json'),
  path.join(outDir, 'apps', 'server', 'package.json'),
);
copyInto(path.join(repoRoot, 'apps', 'web', 'dist'), path.join(outDir, 'apps', 'web', 'dist'));
for (const workspacePackage of ['contracts', 'kator-core']) {
  const packageName = workspacePackage === 'contracts' ? '@kator/contracts' : '@kator/core';
  const packageDir = path.join(repoRoot, 'packages', workspacePackage);
  const stagedPackage = path.join(outDir, 'packages', workspacePackage);
  copyInto(path.join(packageDir, 'dist'), path.join(stagedPackage, 'dist'));
  copyRuntimePackageJson(
    path.join(packageDir, 'package.json'),
    path.join(stagedPackage, 'package.json'),
  );
  const modulePackage = path.join(outDir, 'node_modules', packageName);
  copyInto(path.join(packageDir, 'dist'), path.join(modulePackage, 'dist'));
  copyRuntimePackageJson(
    path.join(packageDir, 'package.json'),
    path.join(modulePackage, 'package.json'),
  );
}
const requireFromServer = createRequire(path.join(repoRoot, 'apps', 'server', 'package.json'));
const threePackageRoot = path.dirname(path.dirname(requireFromServer.resolve('three')));
for (const file of [
  'package.json',
  'LICENSE',
  'build/three.cjs',
  'build/three.core.js',
  'build/three.module.js',
]) {
  copyInto(path.join(threePackageRoot, file), path.join(outDir, 'node_modules', 'three', file));
}
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  copyInto(path.join(repoRoot, file), path.join(outDir, file));
}

const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const bundledTools = {
  node: null,
  git: null,
  ffmpeg: null,
  onnxruntime: null,
  ocrWorker: null,
  speechWorker: null,
  voxpocketRuntime: null,
  whisperRuntime: null,
  crispasrRuntime: null,
};
const toolVerification = { node: null, git: null };

function verifiedPreparedTool(tool) {
  if (!pins || !pins[tool]) return null;
  const pin = pins[tool];
  const cacheDir = toolCacheDirectory(cacheRoot, tool, pin);
  const inspected = verifyPreparedTool(cacheDir, { target, tool, pin });
  return inspected.ok ? inspected : null;
}

if (pins && !allowMissingTools) {
  const missing = ['node', 'git', 'ffmpeg', 'onnxruntime'].filter(
    (tool) => !verifiedPreparedTool(tool),
  );
  if (missing.length > 0) {
    const prepared = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'prepare-runtime-tools.mjs'), '--target', target],
      { stdio: 'inherit' },
    );
    if (prepared.status !== 0) {
      throw new Error(
        `Could not prepare pinned runtime tools for ${target}; pass --allow-missing-tools for a JS-only staging check.`,
      );
    }
  }
}

function stagePinnedTool(tool, runtimeDirectory) {
  if (!pins) return;
  const pin = pins[tool];
  const verified = verifiedPreparedTool(tool);
  if (!verified) {
    if (allowMissingTools) {
      console.warn(`Warning: packaging without verified pinned ${tool} (--allow-missing-tools).`);
      return;
    }
    throw new Error(`Refusing to package unverified or missing pinned ${tool} for ${target}`);
  }
  if (tool === 'git' && target.startsWith('win32-')) {
    copyGitRuntime(verified.cacheDir, path.join(outDir, runtimeDirectory));
  } else {
    copyPreparedTool(verified.cacheDir, path.join(outDir, runtimeDirectory));
  }
  const stagedBinaryPath = path.join(
    outDir,
    runtimeDirectory,
    ...verified.metadata.binaryRelativePath.split('/'),
  );
  const stagedSha256 = sha256File(stagedBinaryPath);
  if (stagedSha256 !== verified.metadata.binarySha256) {
    throw new Error(`Staged ${tool} binary does not match its verified cache digest`);
  }
  if (verified.metadata.companionBinaryRelativePath) {
    const companionPath = path.join(
      outDir,
      runtimeDirectory,
      ...verified.metadata.companionBinaryRelativePath.split('/'),
    );
    const companionSha256 = sha256File(companionPath);
    if (companionSha256 !== verified.metadata.companionBinarySha256) {
      throw new Error(`Staged ${tool} companion binary does not match its verified cache digest`);
    }
    toolVerification[tool] = {
      version: pin.version,
      archiveSha256: pin.sha256,
      binaryRelativePath: verified.metadata.binaryRelativePath,
      binarySha256: stagedSha256,
      companionBinaryRelativePath: verified.metadata.companionBinaryRelativePath,
      companionBinarySha256: companionSha256,
    };
  } else {
    toolVerification[tool] = {
      version: pin.version,
      archiveSha256: pin.sha256,
      binaryRelativePath: verified.metadata.binaryRelativePath,
      binarySha256: stagedSha256,
    };
  }
  bundledTools[tool] = pin.version;
}

stagePinnedTool('node', 'node');
stagePinnedTool('git', 'git');
stagePinnedTool('ffmpeg', 'ffmpeg');

function stageOcrWorker() {
  if (!pins) return null;
  const workerPin = pins.ocrWorker;
  const ortPin = pins.onnxruntime;
  if (allowMissingTools) {
    console.warn(
      'Warning: packaging without the native OCR worker or ONNX Runtime (--allow-missing-tools).',
    );
    return null;
  }
  const workerBuild = buildRustCrate(workerPin, 'native OCR worker');
  const ort = verifiedPreparedTool('onnxruntime');
  if (!ort) {
    throw new Error(`Refusing to package unverified or missing pinned onnxruntime for ${target}`);
  }
  const workersDir = path.join(outDir, 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  const workerTarget = path.join(workersDir, workerPin.binaryName);
  fs.copyFileSync(workerBuild, workerTarget);

  const ortSource = path.join(ort.cacheDir, ...ort.metadata.binaryRelativePath.split('/'));
  const ortTarget = path.join(workersDir, path.basename(ortSource));
  fs.copyFileSync(ortSource, ortTarget);

  const licenseRelativePaths = ['LICENSE'];
  for (const [sourceName, stagedName] of [
    ['LICENSE.txt', 'ONNX-RUNTIME-LICENSE.txt'],
    ['ThirdPartyNotices.txt', 'ONNX-RUNTIME-THIRD-PARTY-NOTICES.txt'],
  ]) {
    const source = path.join(ort.cacheDir, sourceName);
    requireFile(source, `The verified ONNX Runtime cache is missing ${sourceName}`);
    fs.copyFileSync(source, path.join(workersDir, stagedName));
    licenseRelativePaths.push(`workers/${stagedName}`);
  }

  const workerSha256 = sha256File(workerTarget);
  const onnxRuntimeSha256 = sha256File(ortTarget);
  bundledTools.onnxruntime = ortPin.version;
  bundledTools.ocrWorker = workerPin.version;
  return {
    schemaVersion: 1,
    crate: 'kator-ppocrv6-worker',
    version: workerPin.version,
    rustToolchain: workerPin.toolchain,
    crateLockSha256: sha256File(path.join(repoRoot, workerPin.crateDir, 'Cargo.lock')),
    binaryRelativePath: `workers/${workerPin.binaryName}`,
    binarySha256: workerSha256,
    onnxRuntime: {
      version: ortPin.version,
      archiveSha256: ortPin.sha256,
      binaryRelativePath: `workers/${path.basename(ortTarget)}`,
      binarySha256: onnxRuntimeSha256,
    },
    licenseRelativePaths,
  };
}

const ocrWorker = stageOcrWorker();

function stageSeparationWorker() {
  const pin = pins?.separationWorker;
  if (!pin) return null;
  if (allowMissingTools) {
    console.warn('Warning: packaging without the vocal separation worker (--allow-missing-tools).');
    return null;
  }
  const { binaryName } = pin;
  const builtBinary = buildRustCrate(pin, 'vocal separation worker');
  const workersDir = path.join(outDir, 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  const workerTarget = path.join(workersDir, binaryName);
  fs.copyFileSync(builtBinary, workerTarget);
  return {
    schemaVersion: 1,
    crate: 'kator-htdemucs-worker',
    binaryRelativePath: `workers/${binaryName}`,
    binarySha256: sha256File(workerTarget),
    reusesOcrOnnxRuntime: Boolean(ocrWorker?.onnxRuntime),
    onnxRuntimeRelativePath: ocrWorker?.onnxRuntime?.binaryRelativePath ?? null,
  };
}

const separationWorker = stageSeparationWorker();

function stageKramaWorker() {
  const pin = pins?.kramaWorker;
  if (!pin) return null;
  if (allowMissingTools) {
    console.warn('Warning: packaging without the Khmer speech worker (--allow-missing-tools).');
    return null;
  }
  const { binaryName } = pin;
  const builtBinary = buildRustCrate(pin, 'Khmer speech worker');
  const workersDir = path.join(outDir, 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  const workerTarget = path.join(workersDir, binaryName);
  fs.copyFileSync(builtBinary, workerTarget);
  return {
    schemaVersion: 1,
    crate: 'kator-krama-worker',
    binaryRelativePath: `workers/${binaryName}`,
    binarySha256: sha256File(workerTarget),
    reusesOcrOnnxRuntime: Boolean(ocrWorker?.onnxRuntime),
    onnxRuntimeRelativePath: ocrWorker?.onnxRuntime?.binaryRelativePath ?? null,
  };
}

const kramaWorker = stageKramaWorker();

function stageVoicePresets() {
  const srcDir = path.join(repoRoot, 'apps', 'server', 'assets', 'voice-presets');
  if (!fs.existsSync(srcDir)) return null;
  const dstDir = path.join(outDir, 'voice-presets');
  fs.mkdirSync(dstDir, { recursive: true });
  const files = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith('.wav') || f === 'PROVENANCE.md')
    .sort();
  for (const file of files) {
    fs.copyFileSync(path.join(srcDir, file), path.join(dstDir, file));
  }
  return {
    schemaVersion: 1,
    relativeDir: 'voice-presets',
    fileCount: files.filter((f) => f.endsWith('.wav')).length,
  };
}

const voicePresets = stageVoicePresets();

function buildRustCrate(pin, label) {
  const crateDir = path.join(repoRoot, pin.crateDir);
  requireFile(path.join(crateDir, 'Cargo.toml'), `The ${label} crate is missing`);
  requireFile(path.join(crateDir, 'Cargo.lock'), `The ${label} lockfile is missing`);
  requireFile(path.join(crateDir, 'rust-toolchain.toml'), `The ${label} toolchain pin is missing`);
  const { program, reused } = reuseRustProgram({
    crateDir,
    pin,
    programsDir: path.join(cacheRoot, RUST_PROGRAMS_DIR),
    build: () => {
      const cargo = process.env['KATOR_CARGO_BINARY']?.trim() || 'cargo';
      const build = spawnSync(cargo, ['build', '--release', '--locked'], {
        cwd: crateDir,
        stdio: 'inherit',
      });
      if (build.error) {
        throw new Error(`Could not run Cargo to build ${label}: ${build.error.message}`);
      }
      if (build.status !== 0) {
        throw new Error(`The pinned ${label} build failed (exit ${String(build.status)})`);
      }
      const binary = path.join(crateDir, 'target', 'release', pin.binaryName);
      requireFile(binary, `The ${label} build did not produce its binary`);
      return binary;
    },
  });
  if (reused) console.log(`Reusing the ${label}: its source and compiler are unchanged`);
  return program;
}

function stageProviderSandbox() {
  const pin = pins?.providerSandbox;
  if (!pin) return null;
  if (allowMissingTools) {
    console.warn(
      'Warning: packaging without the Windows provider sandbox helper (--allow-missing-tools).',
    );
    return null;
  }
  const built = buildRustCrate(pin, 'Windows provider sandbox helper');
  const helperDir = path.join(outDir, 'provider-sandbox');
  fs.mkdirSync(helperDir, { recursive: true });
  const helperTarget = path.join(helperDir, pin.binaryName);
  fs.copyFileSync(built, helperTarget);
  bundledTools.providerSandbox = pin.version;
  return {
    schemaVersion: 1,
    crate: 'kator-provider-sandbox',
    version: pin.version,
    rustToolchain: pin.toolchain,
    crateLockSha256: sha256File(path.join(repoRoot, pin.crateDir, 'Cargo.lock')),
    binaryRelativePath: `provider-sandbox/${pin.binaryName}`,
    binarySha256: sha256File(helperTarget),
  };
}

const providerSandbox = stageProviderSandbox();

function stageSpeechWorker() {
  const pin = pins?.speechWorker;
  if (!pin) return null;
  if (allowMissingTools) {
    console.warn('Warning: packaging without the native speech worker (--allow-missing-tools).');
    return null;
  }
  const built = buildRustCrate(pin, 'native speech worker');
  const workersDir = path.join(outDir, 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  const workerTarget = path.join(workersDir, pin.binaryName);
  fs.copyFileSync(built, workerTarget);
  bundledTools.speechWorker = pin.version;

  let sherpaRuntime = null;
  const verifiedSherpa = verifiedPreparedTool('sherpaOnnx');
  const resolvedSherpa = sherpaDllArg.trim()
    ? path.resolve(sherpaDllArg.trim())
    : verifiedSherpa
      ? path.join(verifiedSherpa.cacheDir, ...verifiedSherpa.metadata.binaryRelativePath.split('/'))
      : '';
  if (resolvedSherpa) {
    requireFile(resolvedSherpa, 'The sherpa-onnx C-API library is missing');
    const stat = fs.lstatSync(resolvedSherpa);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`The sherpa-onnx C-API library must be a regular file: ${resolvedSherpa}`);
    }
    const sherpaTarget = path.join(workersDir, 'sherpa-onnx-c-api.dll');
    fs.copyFileSync(resolvedSherpa, sherpaTarget);
    sherpaRuntime = {
      binaryRelativePath: 'workers/sherpa-onnx-c-api.dll',
      binarySha256: sha256File(sherpaTarget),
    };
  }

  return {
    schemaVersion: 1,
    crate: 'kator-speech-worker',
    version: pin.version,
    rustToolchain: pin.toolchain,
    crateLockSha256: sha256File(path.join(repoRoot, pin.crateDir, 'Cargo.lock')),
    binaryRelativePath: `workers/${pin.binaryName}`,
    binarySha256: sha256File(workerTarget),
    ...(sherpaRuntime ? { sherpaRuntime } : {}),
  };
}

const speechWorker = stageSpeechWorker();

function stageVoxpocketRuntime() {
  const pin = pins?.voxpocketRuntime;
  if (!pin) return null;
  if (allowMissingTools) {
    console.warn(
      'Warning: packaging without the native VoxPocket runtime (--allow-missing-tools).',
    );
    return null;
  }
  const binarySource = voxpocketBinArg.trim();
  if (!binarySource) return stagePreparedVoxpocket(pin);
  const resolvedSource = path.resolve(binarySource);
  requireFile(resolvedSource, 'The native VoxPocket runtime binary is missing');
  const sourceStat = fs.lstatSync(resolvedSource);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error(
      `The native VoxPocket runtime binary must be a regular file: ${resolvedSource}`,
    );
  }
  const patchPath = path.join(repoRoot, ...pin.patchRelativePath.split('/'));
  requireFile(patchPath, 'The pinned VoxPocket Windows patch is missing');

  const workersDir = path.join(outDir, 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  const binaryTarget = path.join(workersDir, pin.binaryName);
  fs.copyFileSync(resolvedSource, binaryTarget);

  const licenseRelativePaths = [];
  for (const [sourceRelative, stagedName] of pin.licenseFiles) {
    const sourceFile = path.join(repoRoot, ...sourceRelative.split('/'));
    requireFile(
      sourceFile,
      `The pinned VoxPocket notice/license file is missing: ${sourceRelative}`,
    );
    fs.copyFileSync(sourceFile, path.join(workersDir, stagedName));
    licenseRelativePaths.push(`workers/${stagedName}`);
  }

  bundledTools.voxpocketRuntime = pin.version;
  return {
    schemaVersion: 1,
    upstreamRepo: pin.upstreamRepo,
    upstreamCommit: pin.upstreamCommit,
    version: pin.version,
    patchRelativePath: pin.patchRelativePath,
    patchSha256: sha256File(patchPath),
    binaryRelativePath: `workers/${pin.binaryName}`,
    binarySha256: sha256File(binaryTarget),
    licenseRelativePaths,
  };
}

/** Copies a verified native build into `rootRelative`, re-checking every file digest. */
function stagePreparedNativeBuild(prepared, rootRelative, label) {
  const destinationRoot = path.join(outDir, ...rootRelative.split('/'));
  fs.rmSync(destinationRoot, { recursive: true, force: true });
  const files = {};
  for (const [relativePath, digest] of Object.entries(prepared.metadata.files)) {
    const destination = path.join(destinationRoot, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(prepared.cacheDir, ...relativePath.split('/')), destination);
    if (sha256File(destination) !== digest) {
      throw new Error(`Staged ${label} file does not match its build digest: ${relativePath}`);
    }
    files[`${rootRelative}/${relativePath}`] = digest;
  }
  return files;
}

/**
 * Bundles the verified CPU, Vulkan and CUDA builds from scripts/build-voxpocket-runtime.mjs into
 * workers/voxpocket/.
 */
function stagePreparedVoxpocket(pin) {
  const found = findPreparedVoxpocket(cacheRoot, { target, pin });
  const prepared = found && withoutCuda ? withoutCudaVariant(found) : found;
  if (!prepared) {
    console.warn(
      `Warning: packaging without the native VoxPocket runtime; run "node scripts/build-voxpocket-runtime.mjs" first (or pass --voxpocket-bin).`,
    );
    return null;
  }
  if (!withoutCuda && !prepared.metadata.variants.includes('cuda')) {
    console.warn(
      'Warning: the packaged voice runtime has no CUDA worker; NVIDIA GPUs will use Vulkan. Run "pnpm runtime:voxpocket" with the CUDA Toolkit 13.x installed to include it.',
    );
  }
  const rootRelative = 'workers/voxpocket';
  const files = stagePreparedNativeBuild(prepared, rootRelative, 'VoxPocket');
  bundledTools.voxpocketRuntime = `${pin.version} (${prepared.metadata.variants.join('+')})`;
  return {
    schemaVersion: 2,
    upstreamRepo: pin.upstreamRepo,
    upstreamCommit: pin.upstreamCommit,
    version: pin.version,
    patchRelativePath: pin.patchRelativePath,
    patchSha256: pin.patchSha256,
    buildInputs: prepared.metadata.buildInputs,
    build: prepared.metadata.build,
    rootRelativePath: rootRelative,
    binaryName: pin.binaryName,
    variants: prepared.metadata.variants,
    files,
    licenseRelativePaths: Object.keys(files).filter((file) => /LICENSE|NOTICE/i.test(file)),
  };
}

const voxpocketRuntime = stageVoxpocketRuntime();

/**
 * Bundles the verified CPU and Vulkan whisper-cli builds from scripts/build-whisper-runtime.mjs
 * into workers/whisper/. The server picks the build at run time (CPU when there is no GPU).
 */
function stageWhisperRuntime() {
  const pin = pins?.whisperRuntime;
  if (!pin) return null;
  const prepared = allowMissingTools ? null : findPreparedWhisper(cacheRoot, { target, pin });
  if (!prepared) {
    console.warn(
      `Warning: packaging without the whisper.cpp runtime (Accurate transcription); run "node scripts/build-whisper-runtime.mjs" first.`,
    );
    return null;
  }
  const rootRelative = 'workers/whisper';
  const files = stagePreparedNativeBuild(prepared, rootRelative, 'whisper.cpp');
  bundledTools.whisperRuntime = `${pin.version} (${prepared.metadata.variants.join('+')})`;
  return {
    schemaVersion: 1,
    upstreamRepo: pin.upstreamRepo,
    upstreamTag: pin.upstreamTag,
    upstreamCommit: pin.upstreamCommit,
    version: pin.version,
    buildInputs: prepared.metadata.buildInputs,
    build: prepared.metadata.build,
    rootRelativePath: rootRelative,
    binaryName: pin.binaryName,
    variants: prepared.metadata.variants,
    files,
    licenseRelativePaths: Object.keys(files).filter((file) => /LICENSE|NOTICE/i.test(file)),
  };
}

const whisperRuntime = stageWhisperRuntime();

/**
 * Bundles the verified CPU and Vulkan CrispASR builds from scripts/prepare-runtime-tools.mjs
 * into workers/crispasr/. Used by Cohere Transcribe 2 Nano (Fast transcription).
 */
function stageCrispasrRuntime() {
  const pin = pins?.crispasrRuntime;
  if (!pin) return null;
  const prepared = allowMissingTools ? null : findPreparedCrispasr(cacheRoot, { target, pin });
  if (!prepared) {
    console.warn(
      `Warning: packaging without the CrispASR runtime (Fast transcription); run "node scripts/prepare-runtime-tools.mjs" first.`,
    );
    return null;
  }
  const rootRelative = 'workers/crispasr';
  const files = stagePreparedNativeBuild(prepared, rootRelative, 'CrispASR');
  bundledTools.crispasrRuntime = `${pin.version} (${prepared.metadata.variants.join('+')})`;
  return {
    schemaVersion: 1,
    upstreamRepo: pin.upstreamRepo,
    upstreamTag: pin.upstreamTag,
    version: pin.version,
    license: pin.license,
    buildInputs: prepared.metadata.buildInputs,
    build: prepared.metadata.build,
    rootRelativePath: rootRelative,
    binaryName: pin.binaryName,
    variants: prepared.metadata.variants,
    files,
    licenseRelativePaths: Object.keys(files).filter((file) => /LICENSE|NOTICE/i.test(file)),
  };
}

const crispasrRuntime = stageCrispasrRuntime();
if (args.includes('--require-engines') && (!whisperRuntime || !voxpocketRuntime)) {
  throw new Error(
    'Installer requires Whisper and VoxPocket. Run pnpm runtime:whisper and pnpm runtime:voxpocket before staging.',
  );
}

const ffmpegSource = !pins && ffmpegDirArg ? path.resolve(ffmpegDirArg) : null;
if (ffmpegSource) {
  const ffmpegExe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const ffprobeExe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  requireFile(path.join(ffmpegSource, 'bin', ffmpegExe), 'FFmpeg bin/ffmpeg is required');
  requireFile(path.join(ffmpegSource, 'bin', ffprobeExe), 'FFmpeg bin/ffprobe is required');
  fs.cpSync(ffmpegSource, path.join(outDir, 'ffmpeg'), { recursive: true });
  bundledTools.ffmpeg = 'provided';
}

const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const { version: appVersion } = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
);
const { DATA_FORMAT_VERSION } = await import(
  pathToFileURL(path.join(repoRoot, 'packages/contracts/dist/index.js')).href
);
const manifest = {
  schemaVersion: 1,
  product: 'Kator',
  version: packageJson.version,
  // The desktop app compares these before it goes back to an older version.
  appVersion,
  dataFormat: DATA_FORMAT_VERSION,
  target,
  serverEntry: 'apps/server/dist/kator.js',
  webRoot: 'apps/web/dist',
  workspacePackages: ['@kator/contracts', '@kator/core'],
  bundledTools,
  toolVerification,
  ...(ocrWorker ? { ocrWorker } : {}),
  ...(separationWorker ? { separationWorker } : {}),
  ...(kramaWorker ? { kramaWorker } : {}),
  ...(voicePresets ? { voicePresets } : {}),
  ...(speechWorker ? { speechWorker } : {}),
  ...(voxpocketRuntime ? { voxpocketRuntime } : {}),
  ...(whisperRuntime ? { whisperRuntime } : {}),
  ...(crispasrRuntime ? { crispasrRuntime } : {}),
  ...(providerSandbox ? { windowsProviderSandbox: providerSandbox } : {}),
};
fs.writeFileSync(
  path.join(outDir, 'runtime-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.log(`Packaged Kator runtime ${target} at ${outDir}`);
console.log(
  `Bundled tools: node=${String(bundledTools.node)}, git=${String(bundledTools.git)}, ffmpeg=${String(bundledTools.ffmpeg)}, onnxruntime=${String(bundledTools.onnxruntime)}, ocrWorker=${String(bundledTools.ocrWorker)}, speechWorker=${String(bundledTools.speechWorker)}, voxpocketRuntime=${String(bundledTools.voxpocketRuntime)}, whisperRuntime=${String(bundledTools.whisperRuntime)}, crispasrRuntime=${String(bundledTools.crispasrRuntime)}, providerSandbox=${String(bundledTools.providerSandbox)}`,
);
