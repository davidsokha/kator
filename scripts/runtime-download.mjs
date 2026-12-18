import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sha256File } from './runtime-cache.mjs';

/** Streams `url` to `destination`, publishing it only when its SHA-256 matches the pin. */
export async function downloadVerified(url, destination, expectedSha256) {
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

/** Reuses a cached archive only when it still matches the pin; otherwise downloads it again. */
export async function ensureVerifiedArchive(pin, downloadsDir, label, force) {
  const archive = path.join(downloadsDir, pin.archiveName);
  if (!force && fs.existsSync(archive) && sha256File(archive) === pin.sha256) {
    console.log(`Using verified cached ${pin.archiveName}`);
    return archive;
  }
  console.log(
    `Downloading ${label}${pin.version ? ` ${pin.version}` : ''} (${pin.archiveName})...`,
  );
  await downloadVerified(pin.url, archive, pin.sha256);
  return archive;
}

export function extractZip(archivePath, destination) {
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

export function findFile(directory, predicate, maxDepth = 4, depth = 0) {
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
