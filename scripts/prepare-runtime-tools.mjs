import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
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

async function prepareNode(pin, cacheRoot, downloadsDir, force) {
  const target = path.join(cacheRoot, 'node');
  if (!force && fs.existsSync(path.join(target, 'node.exe'))) return;
  const archive = path.join(downloadsDir, pin.archiveName);
  if (force || !fs.existsSync(archive) || sha256File(archive) !== pin.sha256) {
    console.log(`Downloading Node.js ${pin.version} (${pin.archiveName})...`);
    await downloadVerified(pin.url, archive, pin.sha256);
  } else {
    console.log(`Using verified cached ${pin.archiveName}`);
  }
  const extractDir = path.join(downloadsDir, `extract-node-${process.pid}`);
  extractZip(archive, extractDir);
  const nodeExe = findFile(extractDir, (name) => name === 'node.exe', 2);
  if (!nodeExe) throw new Error(`node.exe was not found in ${pin.archiveName}`);
  const sourceDir = path.dirname(nodeExe);
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(nodeExe, path.join(target, 'node.exe'));
  const license = path.join(sourceDir, 'LICENSE');
  if (fs.existsSync(license)) fs.copyFileSync(license, path.join(target, 'LICENSE'));
  fs.rmSync(extractDir, { recursive: true, force: true });
}

async function prepareGit(pin, cacheRoot, downloadsDir, force) {
  const target = path.join(cacheRoot, 'git');
  if (!force && fs.existsSync(path.join(target, 'cmd', 'git.exe'))) return;
  const archive = path.join(downloadsDir, pin.archiveName);
  if (force || !fs.existsSync(archive) || sha256File(archive) !== pin.sha256) {
    console.log(`Downloading MinGit ${pin.version} (${pin.archiveName})...`);
    await downloadVerified(pin.url, archive, pin.sha256);
  } else {
    console.log(`Using verified cached ${pin.archiveName}`);
  }
  const extractDir = path.join(downloadsDir, `extract-git-${process.pid}`);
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
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(gitRoot, target, { recursive: true, dereference: true });
  fs.rmSync(extractDir, { recursive: true, force: true });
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

await prepareNode(pinSet.node, cacheRoot, downloadsDir, force);
await prepareGit(pinSet.git, cacheRoot, downloadsDir, force);

const metadata = {
  schemaVersion: 1,
  target,
  preparedDate: '2026-12-16',
  tools: {
    node: {
      version: pinSet.node.version,
      archive: pinSet.node.archiveName,
      sha256: pinSet.node.sha256,
    },
    git: {
      version: pinSet.git.version,
      archive: pinSet.git.archiveName,
      sha256: pinSet.git.sha256,
    },
  },
};
fs.writeFileSync(path.join(cacheRoot, 'tools.json'), `${JSON.stringify(metadata, null, 2)}\n`);
console.log(`Pinned runtime tools ready in ${cacheRoot}`);
