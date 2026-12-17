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
  throw new Error(`Unsupported pinned runtime tool: ${tool}`);
}

function companionRelativePath(tool, target) {
  if (tool !== 'ffmpeg') return null;
  return target.startsWith('win32-') ? 'bin/ffprobe.exe' : 'bin/ffprobe';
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
