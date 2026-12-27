import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const TOOL_METADATA_FILE = '.kator-tool.json';

function safeSegment(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '_');
}

export function sha256File(filePath) {
  const hash = createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

/**
 * Prepared tool caches are immutable for one exact pin: target tool version plus archive SHA-256.
 * A changed pin selects a different directory, so an older executable can never be relabeled.
 */
export function toolCacheDirectory(cacheRoot, tool, pin) {
  return path.join(
    cacheRoot,
    'tools',
    safeSegment(tool),
    `${safeSegment(pin.version)}-${pin.sha256}`,
  );
}

function allowedBinaryRelativePaths(tool, target) {
  const windows = target.startsWith('win32-');
  if (tool === 'node') return [windows ? 'node.exe' : 'node'];
  if (tool === 'git') {
    return windows ? ['cmd/git.exe', 'bin/git.exe'] : ['cmd/git', 'bin/git'];
  }
  if (tool === 'ffmpeg') return [windows ? 'bin/ffmpeg.exe' : 'bin/ffmpeg'];
  if (tool === 'onnxruntime') return [windows ? 'onnxruntime.dll' : 'libonnxruntime.so'];
  if (tool === 'sherpaOnnx') return [windows ? 'sherpa-onnx-c-api.dll' : 'libsherpa-onnx-c-api.so'];
  if (tool === 'whisperCpp') return [windows ? 'whisper-cli.exe' : 'whisper-cli'];
  throw new Error(`Unsupported pinned runtime tool: ${tool}`);
}

function companionRelativePath(tool, target) {
  if (tool !== 'ffmpeg') return null;
  return target.startsWith('win32-') ? 'bin/ffprobe.exe' : 'bin/ffprobe';
}

/**
 * The MinGit files Kator ships on Windows. Project history only runs local built-in commands
 * (init, add, commit, status, rev-parse, ls-tree, checkout, show), so the network transports,
 * credential manager, SSH, MSYS2 shell and Perl/shell scripts are left out. The DLLs are the full
 * import closure of git.exe; recheck them when the MinGit pin changes.
 */
export const GIT_RUNTIME_PATHS = [
  'LICENSE.txt',
  'cmd/git.exe',
  'etc/gitattributes',
  'etc/gitconfig',
  'etc/package-versions.txt',
  'ucrt64/bin/git.exe',
  'ucrt64/bin/libiconv-2.dll',
  'ucrt64/bin/libintl-8.dll',
  'ucrt64/bin/libpcre2-8-0.dll',
  'ucrt64/bin/libz-1.dll',
  'ucrt64/share/git-core/templates/description',
  'ucrt64/share/git-core/templates/info/exclude',
  // License directories for the DLLs above and the statically linked MinGW runtime.
  'ucrt64/share/licenses/gettext-runtime',
  'ucrt64/share/licenses/libgcc',
  'ucrt64/share/licenses/libiconv',
  'ucrt64/share/licenses/libwinpthread',
  'ucrt64/share/licenses/pcre2',
  'ucrt64/share/licenses/zlib',
];

/** Copies only GIT_RUNTIME_PATHS and fails when a new pin no longer contains one of them. */
export function copyGitRuntime(source, destination) {
  for (const relativePath of GIT_RUNTIME_PATHS) {
    const from = path.join(source, ...relativePath.split('/'));
    if (!fs.existsSync(from)) throw new Error(`The pinned MinGit has no ${relativePath}`);
    const to = path.join(destination, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.cpSync(from, to, { recursive: true });
  }
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function writeToolMetadata(
  cacheDir,
  { target, tool, pin, binaryRelativePath, companionBinaryRelativePath },
) {
  const binaryPath = path.resolve(cacheDir, binaryRelativePath);
  if (!isWithin(path.resolve(cacheDir), binaryPath)) {
    throw new Error(`Prepared binary escapes its cache directory: ${binaryRelativePath}`);
  }
  const metadata = {
    schemaVersion: 1,
    product: 'Kator',
    target,
    tool,
    version: pin.version,
    archive: pin.archiveName,
    archiveSha256: pin.sha256,
    binaryRelativePath: binaryRelativePath.split(path.sep).join('/'),
    binarySha256: sha256File(binaryPath),
  };
  if (companionBinaryRelativePath) {
    const companionPath = path.resolve(cacheDir, companionBinaryRelativePath);
    if (!isWithin(path.resolve(cacheDir), companionPath)) {
      throw new Error(
        `Prepared companion binary escapes its cache directory: ${companionBinaryRelativePath}`,
      );
    }
    metadata.companionBinaryRelativePath = companionBinaryRelativePath.split(path.sep).join('/');
    metadata.companionBinarySha256 = sha256File(companionPath);
  }
  fs.writeFileSync(
    path.join(cacheDir, TOOL_METADATA_FILE),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  return metadata;
}

/**
 * Verifies a prepared cache entry against its exact pin and the recorded binary digest. Returns
 * a failure result instead of throwing so callers can rebuild or refuse to stage.
 */
export function verifyPreparedTool(cacheDir, { target, tool, pin }) {
  try {
    const metadataPath = path.join(cacheDir, TOOL_METADATA_FILE);
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (
      metadata?.schemaVersion !== 1 ||
      metadata?.product !== 'Kator' ||
      metadata?.target !== target ||
      metadata?.tool !== tool ||
      metadata?.version !== pin.version ||
      metadata?.archive !== pin.archiveName ||
      metadata?.archiveSha256 !== pin.sha256
    ) {
      return { ok: false, reason: 'metadata does not match the current runtime pin' };
    }
    const allowedPaths = allowedBinaryRelativePaths(tool, target);
    const normalizedRelative = String(metadata.binaryRelativePath ?? '').replaceAll('\\', '/');
    if (!allowedPaths.includes(normalizedRelative)) {
      return { ok: false, reason: 'recorded binary path is not valid for this tool' };
    }
    const binaryPath = path.resolve(cacheDir, ...normalizedRelative.split('/'));
    if (!isWithin(path.resolve(cacheDir), binaryPath)) {
      return { ok: false, reason: 'recorded binary path escapes the cache directory' };
    }
    let stat;
    try {
      stat = fs.lstatSync(binaryPath);
    } catch {
      return { ok: false, reason: 'prepared binary is missing' };
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return { ok: false, reason: 'prepared binary is not a regular file' };
    }
    const actualBinarySha256 = sha256File(binaryPath);
    if (actualBinarySha256 !== metadata.binarySha256) {
      return { ok: false, reason: 'prepared binary digest does not match its metadata' };
    }
    const companionRelative = companionRelativePath(tool, target);
    if (companionRelative) {
      const recordedCompanion = String(metadata.companionBinaryRelativePath ?? '').replaceAll(
        '\\',
        '/',
      );
      if (recordedCompanion !== companionRelative) {
        return {
          ok: false,
          reason: 'companion binary path does not match the current runtime pin',
        };
      }
      const companionPath = path.resolve(cacheDir, ...companionRelative.split('/'));
      if (!isWithin(path.resolve(cacheDir), companionPath)) {
        return { ok: false, reason: 'companion binary path escapes the cache directory' };
      }
      let companionStat;
      try {
        companionStat = fs.lstatSync(companionPath);
      } catch {
        return { ok: false, reason: 'prepared companion binary is missing' };
      }
      if (!companionStat.isFile() || companionStat.isSymbolicLink()) {
        return { ok: false, reason: 'prepared companion binary is not a regular file' };
      }
      if (sha256File(companionPath) !== metadata.companionBinarySha256) {
        return {
          ok: false,
          reason: 'prepared companion binary digest does not match its metadata',
        };
      }
    }
    return {
      ok: true,
      metadata,
      cacheDir: path.resolve(cacheDir),
      binaryPath,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Native runtimes built from pinned source (VoxPocket, whisper.cpp) are not downloaded, so they
 * have no archive digest. Their cache key hashes every build input instead: a changed commit,
 * patch, dependency, tool or flag selects a different directory, and an older build can never be
 * relabeled. Each build variant lives in its own folder; only listed variants may be packaged.
 */
function nativeBuildCacheDirectory(cacheRoot, tool, pin, buildInputs) {
  const key = createHash('sha256').update(JSON.stringify(buildInputs)).digest('hex');
  return path.join(cacheRoot, 'tools', tool, `${safeSegment(pin.version)}-${key}`);
}

function listFiles(root, directory = root) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(root, fullPath));
    else if (entry.isFile() && entry.name !== TOOL_METADATA_FILE) {
      files.push(path.relative(root, fullPath).split(path.sep).join('/'));
    }
  }
  return files.sort();
}

/** Records the digest of every staged file so packaging can refuse a modified build. */
function writeNativeBuildMetadata(cacheDir, { tool, variants, target, pin, buildInputs, build }) {
  const files = {};
  for (const relativePath of listFiles(cacheDir)) {
    files[relativePath] = sha256File(path.join(cacheDir, ...relativePath.split('/')));
  }
  const metadata = {
    schemaVersion: 1,
    product: 'Kator',
    target,
    tool,
    version: pin.version,
    buildInputs,
    build,
    variants: variants.filter((variant) => files[`${variant}/${pin.binaryName}`]),
    files,
  };
  fs.writeFileSync(
    path.join(cacheDir, TOOL_METADATA_FILE),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  return metadata;
}

/** Verifies a prepared native build: pin, layout and every recorded file digest. */
function verifyPreparedNativeBuild(cacheDir, { tool, label, variants, required, target, pin }) {
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(cacheDir, TOOL_METADATA_FILE), 'utf8'));
    if (
      metadata?.schemaVersion !== 1 ||
      metadata?.product !== 'Kator' ||
      metadata?.target !== target ||
      metadata?.tool !== tool ||
      metadata?.version !== pin.version ||
      metadata?.buildInputs?.upstreamCommit !== pin.upstreamCommit ||
      (pin.patchSha256 !== undefined && metadata?.buildInputs?.patchSha256 !== pin.patchSha256)
    ) {
      return { ok: false, reason: `metadata does not match the current ${label} pin` };
    }
    const files = metadata.files ?? {};
    for (const variant of required) {
      if (!files[`${variant}/${pin.binaryName}`]) {
        return {
          ok: false,
          reason: `the ${variant.toUpperCase()} build is missing from the metadata`,
        };
      }
    }
    // Only shipped variants may be packaged; a build with any other variant is not reused.
    const unshipped = Object.keys(files).find((file) => {
      const folder = file.includes('/') ? file.slice(0, file.indexOf('/')) : null;
      return folder !== null && !variants.includes(folder);
    });
    if (unshipped) {
      return {
        ok: false,
        reason: `the build contains a variant that is not shipped: ${unshipped}`,
      };
    }
    const root = path.resolve(cacheDir);
    for (const [relativePath, digest] of Object.entries(files)) {
      const filePath = path.resolve(root, ...relativePath.split('/'));
      if (!isWithin(root, filePath)) {
        return { ok: false, reason: `recorded file escapes the cache directory: ${relativePath}` };
      }
      let stat;
      try {
        stat = fs.lstatSync(filePath);
      } catch {
        return { ok: false, reason: `prepared file is missing: ${relativePath}` };
      }
      if (!stat.isFile() || stat.isSymbolicLink()) {
        return { ok: false, reason: `prepared file is not a regular file: ${relativePath}` };
      }
      if (sha256File(filePath) !== digest) {
        return { ok: false, reason: `prepared file digest does not match: ${relativePath}` };
      }
    }
    return { ok: true, metadata, cacheDir: root };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The newest verified build of `tool` for this pin under `cacheRoot`, if any. */
function findPreparedNativeBuild(cacheRoot, options) {
  const dir = path.join(cacheRoot, 'tools', options.tool);
  if (!fs.existsSync(dir)) return null;
  const prefix = `${safeSegment(options.pin.version)}-`;
  const candidates = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => path.join(dir, entry.name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const candidate of candidates) {
    const verified = verifyPreparedNativeBuild(candidate, options);
    if (verified.ok) return verified;
  }
  return null;
}

export const VOXPOCKET_TOOL = 'voxpocket';
/** Build variants, each in its own folder. CPU is required. */
export const VOXPOCKET_VARIANTS = /** @type {const} */ (['cpu', 'vulkan', 'cuda']);
const voxpocketOptions = {
  tool: VOXPOCKET_TOOL,
  label: 'VoxPocket',
  variants: VOXPOCKET_VARIANTS,
  required: ['cpu'],
};

export function voxpocketBuildInputs(pin, cmakeArgs, cudaToolkit = null) {
  return {
    upstreamCommit: pin.upstreamCommit,
    patchSha256: pin.patchSha256,
    jsonSha256: pin.jsonTarball.sha256,
    cmakeSha256: pin.buildTools.cmake.sha256,
    ninjaSha256: pin.buildTools.ninja.sha256,
    ...(cudaToolkit ? { cudaToolkitVersion: cudaToolkit.version } : {}),
    cmakeArgs,
  };
}

export function voxpocketCacheDirectory(cacheRoot, pin, buildInputs) {
  return nativeBuildCacheDirectory(cacheRoot, VOXPOCKET_TOOL, pin, buildInputs);
}

export function writeVoxpocketMetadata(cacheDir, { target, pin, buildInputs, build }) {
  return writeNativeBuildMetadata(cacheDir, {
    ...voxpocketOptions,
    target,
    pin,
    buildInputs,
    build,
  });
}

export function verifyPreparedVoxpocket(cacheDir, { target, pin }) {
  return verifyPreparedNativeBuild(cacheDir, { ...voxpocketOptions, target, pin });
}

export function findPreparedVoxpocket(cacheRoot, { target, pin }) {
  return findPreparedNativeBuild(cacheRoot, { ...voxpocketOptions, target, pin });
}

/** A prepared VoxPocket build as packaged without its CUDA worker and NVIDIA files. */
export function withoutCudaVariant(prepared) {
  const { metadata } = prepared;
  return {
    ...prepared,
    metadata: {
      ...metadata,
      variants: metadata.variants.filter((variant) => variant !== 'cuda'),
      files: Object.fromEntries(
        Object.entries(metadata.files).filter(
          ([file]) => !file.startsWith('cuda/') && file !== 'NVIDIA-CUDA-LICENSE.txt',
        ),
      ),
    },
  };
}

/**
 * whisper.cpp `whisper-cli`: a portable CPU build that always ships, and a Vulkan build the
 * server selects automatically when a suitable GPU is present (falling back to CPU).
 */
export const WHISPER_TOOL = 'whisper';
export const WHISPER_VARIANTS = /** @type {const} */ (['cpu', 'vulkan']);
const whisperOptions = {
  tool: WHISPER_TOOL,
  label: 'whisper.cpp',
  variants: WHISPER_VARIANTS,
  required: WHISPER_VARIANTS,
};

export function whisperBuildInputs(pin, cmakeArgs) {
  return {
    upstreamCommit: pin.upstreamCommit,
    cmakeSha256: pin.buildTools.cmake.sha256,
    ninjaSha256: pin.buildTools.ninja.sha256,
    vulkanBuildTools: Object.fromEntries(
      pin.vulkanBuildTools.map((tool) => [tool.archiveName, tool.sha256]),
    ),
    cmakeArgs,
  };
}

export function whisperCacheDirectory(cacheRoot, pin, buildInputs) {
  return nativeBuildCacheDirectory(cacheRoot, WHISPER_TOOL, pin, buildInputs);
}

export function writeWhisperMetadata(cacheDir, { target, pin, buildInputs, build }) {
  return writeNativeBuildMetadata(cacheDir, {
    ...whisperOptions,
    target,
    pin,
    buildInputs,
    build,
  });
}

export function verifyPreparedWhisper(cacheDir, { target, pin }) {
  return verifyPreparedNativeBuild(cacheDir, { ...whisperOptions, target, pin });
}

export function findPreparedWhisper(cacheRoot, { target, pin }) {
  return findPreparedNativeBuild(cacheRoot, { ...whisperOptions, target, pin });
}

/**
 * CrispASR `crispasr.exe` (Cohere Transcribe 2 Nano Q8_0): a portable CPU build that always ships,
 * and a Vulkan build the server selects automatically when a suitable GPU is present.
 */
export const CRISPASR_TOOL = 'crispasr';
export const CRISPASR_VARIANTS = /** @type {const} */ (['cpu', 'vulkan']);
const crispasrOptions = {
  tool: CRISPASR_TOOL,
  label: 'CrispASR',
  variants: CRISPASR_VARIANTS,
  required: CRISPASR_VARIANTS,
};

export function crispasrBuildInputs(pin) {
  return {
    upstreamTag: pin.upstreamTag,
    cpuSha256: pin.cpu.sha256,
    vulkanSha256: pin.vulkan.sha256,
  };
}

export function crispasrCacheDirectory(cacheRoot, pin, buildInputs) {
  return nativeBuildCacheDirectory(cacheRoot, CRISPASR_TOOL, pin, buildInputs);
}

export function writeCrispasrMetadata(cacheDir, { target, pin, buildInputs, build }) {
  return writeNativeBuildMetadata(cacheDir, {
    ...crispasrOptions,
    target,
    pin,
    buildInputs,
    build,
  });
}

export function verifyPreparedCrispasr(cacheDir, { target, pin }) {
  return verifyPreparedNativeBuild(cacheDir, { ...crispasrOptions, target, pin });
}

export function findPreparedCrispasr(cacheRoot, { target, pin }) {
  return findPreparedNativeBuild(cacheRoot, { ...crispasrOptions, target, pin });
}
