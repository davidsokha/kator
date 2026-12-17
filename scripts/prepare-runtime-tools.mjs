import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  sha256File,
  toolCacheDirectory,
  TOOL_METADATA_FILE,
  verifyPreparedTool,
  writeToolMetadata,
} from './runtime-cache.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

async function downloadVerified(url, destination, expectedSha256) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = `${destination}.part`;
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'kator-runtime-tools/1' },
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed (${String(response.status)}) for ${url}`);
  }
  const hash = createHash('sha256');
  let bytes = 0;
  const hashPassThrough = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), hashPassThrough, fs.createWriteStream(temp));
    const digest = hash.digest('hex');
    if (digest !== expectedSha256) {
      throw new Error(
        `Checksum mismatch for ${path.basename(destination)}: expected ${expectedSha256}, got ${digest}`,
      );
    }
    fs.rmSync(destination, { force: true });
    fs.renameSync(temp, destination);
    return bytes;
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function extractZip(archivePath, destination) {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  const attempts =
    process.platform === 'win32'
      ? [
          ['tar', ['-xf', archivePath, '-C', destination]],
          [
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              `Expand-Archive -LiteralPath '${archivePath.replaceAll("'", "''")}' -DestinationPath '${destination.replaceAll("'", "''")}' -Force`,
            ],
          ],
        ]
      : [
          ['unzip', ['-q', archivePath, '-d', destination]],
          ['python3', ['-m', 'zipfile', '-e', archivePath, destination]],
        ];
  const errors = [];
  for (const [command, commandArgs] of attempts) {
    const result = spawnSync(command, commandArgs, { encoding: 'utf8' });
    if (result.status === 0) return;
    errors.push(`${command}: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`);
  }
  throw new Error(`Could not extract ${archivePath}: ${errors.join(' | ')}`);
}

function findFile(directory, predicate, maxDepth = 4, depth = 0) {
  if (depth > maxDepth) return null;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isFile() && predicate(entry.name, fullPath)) return fullPath;
    if (entry.isDirectory()) {
      const found = findFile(fullPath, predicate, maxDepth, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function ensureVerifiedArchive(pin, downloadsDir, label, force) {
  const archive = path.join(downloadsDir, pin.archiveName);
  if (!force && fs.existsSync(archive) && sha256File(archive) === pin.sha256) {
    console.log(`Using verified cached ${pin.archiveName}`);
    return archive;
  }
  console.log(`Downloading ${label} ${pin.version} (${pin.archiveName})...`);
  return downloadVerified(pin.url, archive, pin.sha256).then(() => archive);
}

async function prepareNode(pin, target, cacheRoot, downloadsDir, force) {
  const cacheDir = toolCacheDirectory(cacheRoot, 'node', pin);
  if (!force) {
    const cached = verifyPreparedTool(cacheDir, { target, tool: 'node', pin });
    if (cached.ok) {
      console.log(`Using verified Node.js ${pin.version} cache`);
      return cacheDir;
    }
  }
  const archive = await ensureVerifiedArchive(pin, downloadsDir, 'Node.js', force);
  const extractDir = path.join(downloadsDir, `extract-node-${process.pid}`);
  try {
    extractZip(archive, extractDir);
    const nodeExe = findFile(extractDir, (name) => name === 'node.exe', 2);
    if (!nodeExe) throw new Error(`node.exe was not found in ${pin.archiveName}`);
    const sourceDir = path.dirname(nodeExe);
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.copyFileSync(nodeExe, path.join(cacheDir, 'node.exe'));
    const license = path.join(sourceDir, 'LICENSE');
    if (fs.existsSync(license)) fs.copyFileSync(license, path.join(cacheDir, 'LICENSE'));
    fs.rmSync(path.join(cacheDir, TOOL_METADATA_FILE), { force: true });
    writeToolMetadata(cacheDir, {
      target,
      tool: 'node',
      pin,
      binaryRelativePath: 'node.exe',
    });
    const verified = verifyPreparedTool(cacheDir, { target, tool: 'node', pin });
    if (!verified.ok) throw new Error(`Prepared Node.js failed verification: ${verified.reason}`);
    return cacheDir;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function prepareFfmpeg(pin, target, cacheRoot, downloadsDir, force) {
  const cacheDir = toolCacheDirectory(cacheRoot, 'ffmpeg', pin);
  if (!force) {
    const cached = verifyPreparedTool(cacheDir, { target, tool: 'ffmpeg', pin });
    if (cached.ok) {
      console.log(`Using verified FFmpeg ${pin.version} cache`);
      return cacheDir;
    }
  }
  const archive = await ensureVerifiedArchive(pin, downloadsDir, 'FFmpeg', force);
  const extractDir = path.join(downloadsDir, `extract-ffmpeg-${process.pid}`);
  try {
    extractZip(archive, extractDir);
    const ffmpegExe = findFile(
      extractDir,
      (name, fullPath) => name === 'ffmpeg.exe' && path.basename(path.dirname(fullPath)) === 'bin',
      4,
    );
    const ffprobeExe = findFile(
      extractDir,
      (name, fullPath) => name === 'ffprobe.exe' && path.basename(path.dirname(fullPath)) === 'bin',
      4,
    );
    if (!ffmpegExe || !ffprobeExe) {
      throw new Error(`ffmpeg.exe or ffprobe.exe was not found in ${pin.archiveName}`);
    }
    const binDir = path.dirname(ffmpegExe);
    const sourceRoot = path.dirname(binDir);
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.cpSync(binDir, path.join(cacheDir, 'bin'), {
      recursive: true,
      dereference: true,
      filter: (candidate) => path.basename(candidate) !== 'ffplay.exe',
    });
    for (const notice of ['LICENSE.txt', 'README.txt']) {
      const source = path.join(sourceRoot, notice);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(cacheDir, notice));
    }
    writeToolMetadata(cacheDir, {
      target,
      tool: 'ffmpeg',
      pin,
      binaryRelativePath: 'bin/ffmpeg.exe',
      companionBinaryRelativePath: 'bin/ffprobe.exe',
    });
    const verified = verifyPreparedTool(cacheDir, { target, tool: 'ffmpeg', pin });
    if (!verified.ok) throw new Error(`Prepared FFmpeg failed verification: ${verified.reason}`);
    return cacheDir;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function prepareGit(pin, target, cacheRoot, downloadsDir, force) {
  const cacheDir = toolCacheDirectory(cacheRoot, 'git', pin);
  if (!force) {
    const cached = verifyPreparedTool(cacheDir, { target, tool: 'git', pin });
    if (cached.ok) {
      console.log(`Using verified MinGit ${pin.version} cache`);
      return cacheDir;
    }
  }
  const archive = await ensureVerifiedArchive(pin, downloadsDir, 'MinGit', force);
  const extractDir = path.join(downloadsDir, `extract-git-${process.pid}`);
  try {
    extractZip(archive, extractDir);
    const gitExe = findFile(
      extractDir,
      (name, fullPath) =>
        name === 'git.exe' &&
        (path.basename(path.dirname(fullPath)) === 'cmd' ||
          path.basename(path.dirname(fullPath)) === 'bin'),
      3,
    );
    if (!gitExe) throw new Error(`git.exe was not found in ${pin.archiveName}`);
    const gitRoot = path.dirname(path.dirname(gitExe));
    const relativeGitExe = path.relative(gitRoot, gitExe).split(path.sep).join('/');
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(cacheDir), { recursive: true });
    fs.cpSync(gitRoot, cacheDir, { recursive: true, dereference: true });
    fs.rmSync(path.join(cacheDir, TOOL_METADATA_FILE), { force: true });
    writeToolMetadata(cacheDir, {
      target,
      tool: 'git',
      pin,
      binaryRelativePath: relativeGitExe,
    });
    const verified = verifyPreparedTool(cacheDir, { target, tool: 'git', pin });
    if (!verified.ok) throw new Error(`Prepared MinGit failed verification: ${verified.reason}`);
    return cacheDir;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function prepareOnnxRuntime(pin, target, cacheRoot, downloadsDir, force) {
  const cacheDir = toolCacheDirectory(cacheRoot, 'onnxruntime', pin);
  if (!force) {
    const cached = verifyPreparedTool(cacheDir, { target, tool: 'onnxruntime', pin });
    if (cached.ok) {
      console.log(`Using verified ONNX Runtime ${pin.version} cache`);
      return cacheDir;
    }
  }
  const archive = await ensureVerifiedArchive(pin, downloadsDir, 'ONNX Runtime', force);
  const extractDir = path.join(downloadsDir, `extract-onnxruntime-${process.pid}`);
  try {
    extractZip(archive, extractDir);
    const library = findFile(extractDir, (name) => name.toLowerCase() === 'onnxruntime.dll', 4);
    if (!library) {
      throw new Error(`onnxruntime.dll was not found in ${pin.archiveName}`);
    }
    const license = findFile(
      extractDir,
      (name) => name.toLowerCase() === 'license' || name.toLowerCase() === 'license.txt',
      3,
    );
    if (!license) {
      throw new Error(`The license file was not found in ${pin.archiveName}`);
    }
    const notices = findFile(
      extractDir,
      (name) => name.toLowerCase() === 'thirdpartynotices.txt',
      3,
    );
    if (!notices) {
      throw new Error(`ThirdPartyNotices.txt was not found in ${pin.archiveName}`);
    }
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.copyFileSync(library, path.join(cacheDir, 'onnxruntime.dll'));
    fs.copyFileSync(license, path.join(cacheDir, 'LICENSE.txt'));
    fs.copyFileSync(notices, path.join(cacheDir, 'ThirdPartyNotices.txt'));
    fs.rmSync(path.join(cacheDir, TOOL_METADATA_FILE), { force: true });
    writeToolMetadata(cacheDir, {
      target,
      tool: 'onnxruntime',
      pin,
      binaryRelativePath: 'onnxruntime.dll',
    });
    const verified = verifyPreparedTool(cacheDir, { target, tool: 'onnxruntime', pin });
    if (!verified.ok) {
      throw new Error(`Prepared ONNX Runtime failed verification: ${verified.reason}`);
    }
    return cacheDir;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function prepareSherpaOnnx(pin, target, cacheRoot, downloadsDir, force) {
  const cacheDir = toolCacheDirectory(cacheRoot, 'sherpaOnnx', pin);
  if (!force) {
    const cached = verifyPreparedTool(cacheDir, { target, tool: 'sherpaOnnx', pin });
    if (cached.ok) {
      console.log(`Using verified sherpa-onnx ${pin.version} cache`);
      return cacheDir;
    }
  }
  const archive = await ensureVerifiedArchive(pin, downloadsDir, 'sherpa-onnx', force);
  const extractDir = path.join(downloadsDir, `extract-sherpa-onnx-${process.pid}`);
  try {
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    const untar = spawnSync('tar', ['-xjf', archive, '-C', extractDir], { stdio: 'inherit' });
    if (untar.status !== 0) {
      throw new Error(`Could not extract ${pin.archiveName} with tar`);
    }
    const sherpaDll = findFile(
      extractDir,
      (name) => name.toLowerCase() === 'sherpa-onnx-c-api.dll',
      4,
    );
    if (!sherpaDll) {
      throw new Error(`sherpa-onnx-c-api.dll was not found in ${pin.archiveName}`);
    }
    const ortDll = findFile(extractDir, (name) => name.toLowerCase() === 'onnxruntime.dll', 4);
    fs.rmSync(cacheDir, { recursive: true, force: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.copyFileSync(sherpaDll, path.join(cacheDir, 'sherpa-onnx-c-api.dll'));
    if (ortDll) {
      fs.copyFileSync(ortDll, path.join(cacheDir, 'onnxruntime.dll'));
    }
    fs.rmSync(path.join(cacheDir, TOOL_METADATA_FILE), { force: true });
    writeToolMetadata(cacheDir, {
      target,
      tool: 'sherpaOnnx',
      pin,
      binaryRelativePath: 'sherpa-onnx-c-api.dll',
    });
    const verified = verifyPreparedTool(cacheDir, { target, tool: 'sherpaOnnx', pin });
    if (!verified.ok) {
      throw new Error(`Prepared sherpa-onnx failed verification: ${verified.reason}`);
    }
    return cacheDir;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

const target = argValue('--target', `${process.platform}-${process.arch}`);
const pinSet = RUNTIME_TARGETS[target];
if (!pinSet) {
  throw new Error(
    `No pinned runtime tool downloads are defined for ${target}; experimental packaging is Windows x64 first (ADR-D01).`,
  );
}
const force = args.includes('--force');
const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const downloadsDir = path.join(cacheRoot, '_downloads');
fs.mkdirSync(cacheRoot, { recursive: true });

const nodeCacheDir = await prepareNode(pinSet.node, target, cacheRoot, downloadsDir, force);
const gitCacheDir = await prepareGit(pinSet.git, target, cacheRoot, downloadsDir, force);
const ffmpegCacheDir = await prepareFfmpeg(pinSet.ffmpeg, target, cacheRoot, downloadsDir, force);
const onnxRuntimeCacheDir = await prepareOnnxRuntime(
  pinSet.onnxruntime,
  target,
  cacheRoot,
  downloadsDir,
  force,
);
const sherpaOnnxCacheDir = await prepareSherpaOnnx(
  pinSet.sherpaOnnx,
  target,
  cacheRoot,
  downloadsDir,
  force,
);

const metadata = {
  schemaVersion: 1,
  target,
  preparedDate: '2026-12-16',
  tools: {
    node: {
      version: pinSet.node.version,
      archive: pinSet.node.archiveName,
      sha256: pinSet.node.sha256,
      cacheDirectory: path.relative(repoRoot, nodeCacheDir),
    },
    git: {
      version: pinSet.git.version,
      archive: pinSet.git.archiveName,
      sha256: pinSet.git.sha256,
      cacheDirectory: path.relative(repoRoot, gitCacheDir),
    },
    ffmpeg: {
      version: pinSet.ffmpeg.version,
      archive: pinSet.ffmpeg.archiveName,
      sha256: pinSet.ffmpeg.sha256,
      cacheDirectory: path.relative(repoRoot, ffmpegCacheDir),
    },
    onnxruntime: {
      version: pinSet.onnxruntime.version,
      archive: pinSet.onnxruntime.archiveName,
      sha256: pinSet.onnxruntime.sha256,
      cacheDirectory: path.relative(repoRoot, onnxRuntimeCacheDir),
    },
    sherpaOnnx: {
      version: pinSet.sherpaOnnx.version,
      archive: pinSet.sherpaOnnx.archiveName,
      sha256: pinSet.sherpaOnnx.sha256,
      cacheDirectory: path.relative(repoRoot, sherpaOnnxCacheDir),
    },
  },
};
fs.writeFileSync(path.join(cacheRoot, 'tools.json'), `${JSON.stringify(metadata, null, 2)}\n`);
console.log(`Pinned runtime tools ready in ${cacheRoot}`);
