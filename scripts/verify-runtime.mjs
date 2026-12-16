import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from './runtime-cache.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build', 'runtime'));
const manifestPath = path.join(runtimeRoot, 'runtime-manifest.json');
if (!fs.existsSync(manifestPath)) {
  throw new Error(`No runtime-manifest.json in ${runtimeRoot}; run "pnpm package:runtime" first`);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

function requireInside(relativePath) {
  const fullPath = path.resolve(runtimeRoot, relativePath);
  if (!fullPath.startsWith(`${runtimeRoot}${path.sep}`)) {
    throw new Error(`Manifest path escapes runtime root: ${relativePath}`);
  }
  if (!fs.existsSync(fullPath)) throw new Error(`Runtime file missing: ${relativePath}`);
  return fullPath;
}

const serverEntry = requireInside(manifest.serverEntry);
requireInside(path.join(manifest.webRoot, 'index.html'));
for (const packageName of manifest.workspacePackages) {
  const packageDir = requireInside(path.join('node_modules', packageName));
  if (fs.lstatSync(packageDir).isSymbolicLink()) {
    throw new Error(`Runtime workspace dependency is still a symlink: ${packageName}`);
  }
  requireInside(path.join('node_modules', packageName, 'dist', 'index.js'));
}
if (fs.existsSync(path.join(runtimeRoot, 'node_modules', 'vite'))) {
  throw new Error('The runtime unexpectedly includes Vite');
}
for (const tool of ['node', 'git', 'ffmpeg']) {
  const expected = manifest.toolVerification?.[tool];
  if (!expected || !manifest.bundledTools?.[tool]) continue;
  for (const [relativeField, shaField, label] of [
    ['binaryRelativePath', 'binarySha256', `${tool} binary`],
    ['companionBinaryRelativePath', 'companionBinarySha256', `${tool} companion binary`],
  ]) {
    const relative = expected[relativeField];
    if (!relative) continue;
    const binaryPath = path.resolve(runtimeRoot, tool, ...String(relative).split('/'));
    if (!binaryPath.startsWith(`${runtimeRoot}${path.sep}`)) {
      throw new Error(`Recorded ${label} path escapes the runtime root`);
    }
    if (!fs.existsSync(binaryPath)) throw new Error(`Staged ${label} is missing`);
    if (sha256File(binaryPath) !== expected[shaField]) {
      throw new Error(`Staged ${label} does not match its pinned digest`);
    }
  }
}
const nodeExecutable = path.join(
  runtimeRoot,
  'node',
  process.platform === 'win32' ? 'node.exe' : 'node',
);
const bundledNode = fs.existsSync(nodeExecutable);
if (manifest.bundledTools?.node && !bundledNode) {
  throw new Error('The manifest lists Node.js but the bundled executable is missing');
}
if (manifest.target === 'win32-x64' && !bundledNode) {
  throw new Error('The Windows x64 runtime must include its pinned Node.js executable');
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-runtime-verify-'));
const emptyPathDir = path.join(scratch, 'empty-path');
fs.mkdirSync(emptyPathDir);
const controlledEnv = {
  ...process.env,
  PATH: emptyPathDir,
  KATOR_STATE_DIR: path.join(scratch, 'state'),
  KATOR_PROJECTS_DIR: path.join(scratch, 'projects'),
  KATOR_MEDIA_ROOTS: path.join(scratch, 'projects'),
  KATOR_RUNTIME_ROOT: runtimeRoot,
  KATOR_PACKAGED_RUNTIME: '1',
};
// The packaged worker must resolve its sibling ONNX Runtime library, not a host override.
delete controlledEnv.ORT_DYLIB_PATH;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a verification port'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function verifyFfmpeg() {
  if (!manifest.bundledTools?.ffmpeg) return;
  for (const [label, relativePath, expectedText] of [
    ['ffmpeg', ['ffmpeg', 'bin', 'ffmpeg.exe'], 'ffmpeg version'],
    ['ffprobe', ['ffmpeg', 'bin', 'ffprobe.exe'], 'ffprobe version'],
  ]) {
    const binaryPath = path.join(runtimeRoot, ...relativePath);
    const version = spawnSync(binaryPath, ['-version'], {
      env: controlledEnv,
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (version.status !== 0 || !version.stdout.includes(expectedText)) {
      throw new Error(
        `Bundled ${label} failed to run: ${version.stderr || version.error?.message}`,
      );
    }
  }
  for (const filter of ['ass', 'drawtext']) {
    const help = spawnSync(
      path.join(runtimeRoot, 'ffmpeg', 'bin', 'ffmpeg.exe'),
      ['-hide_banner', '-h', `filter=${filter}`],
      { env: controlledEnv, encoding: 'utf8', timeout: 10_000 },
    );
    if (help.status !== 0 || !help.stdout.includes(`Filter ${filter}`)) {
      throw new Error(`Bundled FFmpeg lacks the ${filter} filter`);
    }
  }
}

function verifyOcrWorker() {
  const worker = manifest.ocrWorker;
  if (!worker) {
    if (manifest.target === 'win32-x64') {
      throw new Error('The Windows x64 runtime must include the pinned native OCR worker');
    }
    return;
  }
  const requireRegularFile = (relativePath, label) => {
    const fullPath = requireInside(relativePath);
    const stat = fs.lstatSync(fullPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`${label} is not a regular file: ${relativePath}`);
    }
    return fullPath;
  };
  const binaryPath = requireRegularFile(worker.binaryRelativePath, 'OCR worker binary');
  if (sha256File(binaryPath) !== worker.binarySha256) {
    throw new Error('Staged OCR worker binary does not match its pinned digest');
  }
  const onnx = worker.onnxRuntime;
  if (!onnx) throw new Error('The bundled OCR worker is missing its ONNX Runtime record');
  const onnxPath = requireRegularFile(onnx.binaryRelativePath, 'ONNX Runtime library');
  if (sha256File(onnxPath) !== onnx.binarySha256) {
    throw new Error('Staged ONNX Runtime library does not match its pinned digest');
  }
  if (
    path.dirname(binaryPath) !== path.dirname(onnxPath) ||
    path.basename(onnxPath).toLowerCase() !== 'onnxruntime.dll'
  ) {
    throw new Error('The bundled ONNX Runtime library must sit beside the OCR worker');
  }
  for (const relativePath of worker.licenseRelativePaths ?? []) {
    requireInside(relativePath);
  }
  const check = spawnSync(binaryPath, ['--check-runtime'], {
    env: controlledEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (check.status !== 0 || !check.stdout.includes('kator-ppocrv6-worker runtime ok')) {
    throw new Error(
      `Bundled OCR worker could not load its ONNX Runtime library: ${check.stderr || check.error?.message || check.stdout}`,
    );
  }
}

function verifyGit() {
  if (!manifest.bundledTools?.git) return;
  const gitExecutable = path.join(
    runtimeRoot,
    'git',
    'cmd',
    process.platform === 'win32' ? 'git.exe' : 'git',
  );
  if (!fs.existsSync(gitExecutable)) throw new Error('Bundled Git executable is missing');
  const version = spawnSync(gitExecutable, ['--version'], {
    env: controlledEnv,
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (version.status !== 0 || !/git version/.test(version.stdout)) {
    throw new Error(`Bundled Git failed to run: ${version.stderr || version.error?.message}`);
  }
  const repo = path.join(scratch, 'git-check');
  fs.mkdirSync(repo);
  const gitRun = (gitArgs) => {
    const result = spawnSync(gitExecutable, gitArgs, {
      cwd: repo,
      env: controlledEnv,
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (result.status !== 0) {
      throw new Error(
        `Bundled Git ${gitArgs[0]} failed: ${result.stderr || result.error?.message}`,
      );
    }
    return result.stdout.trim();
  };
  gitRun(['init', '-b', 'main']);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'media/\n');
  gitRun(['add', '.gitignore']);
  gitRun([
    '-c',
    'user.name=Kator',
    '-c',
    'user.email=kator@localhost',
    'commit',
    '-m',
    'Verify Git',
  ]);
  if (!/^[0-9a-f]{40}$/.test(gitRun(['rev-parse', 'HEAD']))) {
    throw new Error('Bundled Git did not create a checkpoint commit');
  }
}

async function verifyServer() {
  const port = await freePort();
  const executable = bundledNode ? nodeExecutable : process.execPath;
  const child = spawn(executable, [serverEntry, '--editor', '--port', String(port)], {
    cwd: runtimeRoot,
    env: controlledEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Runtime server startup timed out. stderr: ${stderr.trim()}`));
      }, 15_000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
        const match = /Kator server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Runtime server exited early (${String(code)}): ${stderr.trim()}`));
      });
    });

    const indexResponse = await fetch(`${baseUrl}/`);
    if (indexResponse.status !== 200) {
      throw new Error(`GET / returned ${String(indexResponse.status)}`);
    }
    const html = await indexResponse.text();
    if (!html.includes('<div id="root"></div>')) {
      throw new Error('The static editor shell was not served');
    }
    const scriptMatch = /<script[^>]+src="([^"]+\.js)"/.exec(html);
    if (!scriptMatch?.[1])
      throw new Error('No built JavaScript entry was referenced by index.html');
    const scriptResponse = await fetch(new URL(scriptMatch[1], baseUrl));
    const scriptBody = await scriptResponse.text();
    if (
      scriptResponse.status !== 200 ||
      !(scriptResponse.headers.get('content-type') ?? '').includes('javascript') ||
      scriptBody.length === 0
    ) {
      throw new Error('The built editor JavaScript asset was not served');
    }
    const missingResponse = await fetch(`${baseUrl}/assets/not-present.js`);
    if (missingResponse.status !== 404) {
      throw new Error(
        `Missing static asset returned ${String(missingResponse.status)} instead of 404`,
      );
    }

    const connectionResponse = await fetch(`${baseUrl}/__kator-dev-server/connection.json`);
    if (connectionResponse.status !== 200) {
      throw new Error(`Connection bootstrap returned ${String(connectionResponse.status)}`);
    }
    const connection = await connectionResponse.json();
    if (!connection.token || connection.serverUrl !== baseUrl) {
      throw new Error('Connection bootstrap did not return the local server credentials');
    }
    const healthResponse = await fetch(`${baseUrl}/health`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (healthResponse.status !== 200 || (await healthResponse.json()).status !== 'ready') {
      throw new Error('Authenticated health check failed');
    }
    const libraryResponse = await fetch(`${baseUrl}/api/library`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (libraryResponse.status !== 200) {
      throw new Error(`Authenticated library request failed (${String(libraryResponse.status)})`);
    }
    console.log(`Runtime verified at ${runtimeRoot} (${baseUrl})`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const force = setTimeout(() => {
          child.kill('SIGKILL');
        }, 5000);
        child.once('exit', () => {
          clearTimeout(force);
          resolve();
        });
      });
    }
  }
}

try {
  verifyGit();
  verifyFfmpeg();
  verifyOcrWorker();
  await verifyServer();
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
