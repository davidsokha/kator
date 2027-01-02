import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File } from './runtime-cache.mjs';
import { componentDigest, resolveRuntimePath } from './runtime-components.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = path.resolve(process.argv[2] ?? path.join(repoRoot, 'build', 'runtime'));
const manifestPath = path.join(runtimeRoot, 'runtime-manifest.json');
if (!fs.existsSync(manifestPath)) {
  throw new Error(`No runtime-manifest.json in ${runtimeRoot}; run "pnpm package:runtime" first`);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const inRuntime = (...segments) => resolveRuntimePath(runtimeRoot, manifest, segments.join('/'));

// Tools the installer keeps beside the runtime: each folder name carries its content digest.
for (const [runtimePath, folder] of Object.entries(manifest.components ?? {})) {
  const directory = inRuntime(runtimePath);
  if (!fs.existsSync(directory)) throw new Error(`Runtime component missing: ${folder}`);
  if (!folder.endsWith(`-${componentDigest(directory)}`)) {
    throw new Error(`Runtime component does not match its digest: ${folder}`);
  }
}

function requireInside(relativePath) {
  const fullPath = path.resolve(runtimeRoot, relativePath);
  if (!fullPath.startsWith(`${runtimeRoot}${path.sep}`)) {
    throw new Error(`Manifest path escapes runtime root: ${relativePath}`);
  }
  const realPath = inRuntime(relativePath);
  if (!fs.existsSync(realPath)) throw new Error(`Runtime file missing: ${relativePath}`);
  return realPath;
}

if (manifest.target === 'win32-x64') {
  for (const [key, command] of [
    ['whisperRuntime', 'runtime:whisper'],
    ['voxpocketRuntime', 'runtime:voxpocket'],
  ]) {
    if (!manifest[key])
      throw new Error('Missing ' + key + '. Run pnpm ' + command + ' and restage the runtime.');
  }
  for (const key of ['separationWorker', 'kramaWorker']) {
    const worker = manifest[key];
    if (!worker) throw new Error('Missing ' + key + '. Restage the Windows runtime.');
    const file = requireInside(worker.binaryRelativePath);
    if (!fs.lstatSync(file).isFile() || sha256File(file) !== worker.binarySha256)
      throw new Error(key + ' failed verification.');
  }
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
for (const file of [
  'package.json',
  'LICENSE',
  'build/three.cjs',
  'build/three.core.js',
  'build/three.module.js',
]) {
  requireInside(path.join('node_modules', 'three', file));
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
    const toolRoot = inRuntime(tool);
    const binaryPath = path.resolve(toolRoot, ...String(relative).split('/'));
    if (!binaryPath.startsWith(`${toolRoot}${path.sep}`)) {
      throw new Error(`Recorded ${label} path escapes the runtime root`);
    }
    if (!fs.existsSync(binaryPath)) throw new Error(`Staged ${label} is missing`);
    if (sha256File(binaryPath) !== expected[shaField]) {
      throw new Error(`Staged ${label} does not match its pinned digest`);
    }
  }
}
const nodeExecutable = inRuntime('node', process.platform === 'win32' ? 'node.exe' : 'node');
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
    const binaryPath = inRuntime(...relativePath);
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
      inRuntime('ffmpeg', 'bin', 'ffmpeg.exe'),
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

function verifySpeechWorker() {
  const worker = manifest.speechWorker;
  if (!worker) {
    if (manifest.target === 'win32-x64') {
      throw new Error('The Windows x64 runtime must include the pinned native speech worker');
    }
    return;
  }
  const binaryPath = requireInside(worker.binaryRelativePath);
  const stat = fs.lstatSync(binaryPath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`Speech worker binary is not a regular file: ${worker.binaryRelativePath}`);
  }
  if (sha256File(binaryPath) !== worker.binarySha256) {
    throw new Error('Staged speech worker binary does not match its pinned digest');
  }
  for (const [field, label] of [['sherpaRuntime', 'sherpa-onnx runtime library']]) {
    const dep = worker[field];
    if (!dep) continue;
    const depPath = requireInside(dep.binaryRelativePath);
    const depStat = fs.lstatSync(depPath);
    if (!depStat.isFile() || depStat.isSymbolicLink()) {
      throw new Error(`Staged ${label} is not a regular file: ${dep.binaryRelativePath}`);
    }
    if (sha256File(depPath) !== dep.binarySha256) {
      throw new Error(`Staged ${label} does not match its pinned digest`);
    }
  }
  const check = spawnSync(binaryPath, ['--check-runtime'], {
    env: controlledEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (check.status !== 0 || !check.stdout.includes('kator-speech-worker runtime ok')) {
    throw new Error(
      `Bundled speech worker failed its runtime check: ${check.stderr || check.error?.message || check.stdout}`,
    );
  }
}

/** Per-variant layout from scripts/build-voxpocket-runtime.mjs (manifest schema 2). */
function verifyVoxpocketVariants(runtime) {
  for (const [relativePath, digest] of Object.entries(runtime.files ?? {})) {
    const filePath = requireInside(relativePath);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`VoxPocket runtime file is not a regular file: ${relativePath}`);
    }
    if (sha256File(filePath) !== digest) {
      throw new Error(`Staged VoxPocket runtime file does not match its digest: ${relativePath}`);
    }
  }
  if (!runtime.variants?.includes('cpu')) {
    throw new Error('The bundled VoxPocket runtime has no CPU build');
  }
  for (const variant of runtime.variants) {
    if (
      variant === 'vulkan' &&
      !fs.existsSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'vulkan-1.dll'))
    ) {
      console.log('Skipped VoxPocket Vulkan startup because the host has no Vulkan loader.');
      continue;
    }
    const binaryPath = requireInside(
      `${runtime.rootRelativePath}/${variant}/${runtime.binaryName}`,
    );
    const check = spawnSync(binaryPath, ['--help'], {
      env: controlledEnv,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}`;
    if (check.error || !output.includes('--model-path')) {
      throw new Error(
        `Bundled VoxPocket ${variant} build failed its startup check: ${check.error?.message || output}`,
      );
    }
  }
}

/**
 * The whisper.cpp builds from scripts/build-whisper-runtime.mjs: every digest, and a startup check
 * of each build. The Vulkan build imports the GPU driver's vulkan-1.dll, which machines without a
 * vendor display driver (CI, VMs) lack; there it is not started, as the server would not use it.
 */
function verifyWhisperRuntime() {
  const runtime = manifest.whisperRuntime;
  if (!runtime) return;
  for (const [relativePath, digest] of Object.entries(runtime.files ?? {})) {
    const filePath = requireInside(relativePath);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`whisper.cpp runtime file is not a regular file: ${relativePath}`);
    }
    if (sha256File(filePath) !== digest) {
      throw new Error(`Staged whisper.cpp runtime file does not match its digest: ${relativePath}`);
    }
  }
  if (!runtime.variants?.includes('cpu')) {
    throw new Error('The bundled whisper.cpp runtime has no CPU build');
  }
  const vulkanLoader = path.join(
    process.env['SystemRoot'] ?? 'C:\\Windows',
    'System32',
    'vulkan-1.dll',
  );
  for (const variant of runtime.variants) {
    if (variant === 'vulkan' && !fs.existsSync(vulkanLoader)) {
      console.log(
        'Skipped the whisper.cpp Vulkan startup check: no Vulkan driver on this machine.',
      );
      continue;
    }
    const binaryPath = requireInside(
      `${runtime.rootRelativePath}/${variant}/${runtime.binaryName}`,
    );
    const check = spawnSync(binaryPath, ['--help'], {
      env: controlledEnv,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}`;
    if (check.error || !output.includes('--model')) {
      throw new Error(
        `Bundled whisper.cpp ${variant} build failed its startup check: ${check.error?.message || output}`,
      );
    }
  }
}

function verifyCrispasrRuntime() {
  const runtime = manifest.crispasrRuntime;
  if (!runtime) return;
  for (const [relativePath, digest] of Object.entries(runtime.files ?? {})) {
    const filePath = requireInside(relativePath);
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`CrispASR runtime file is not a regular file: ${relativePath}`);
    }
    if (sha256File(filePath) !== digest) {
      throw new Error(`Staged CrispASR runtime file does not match its digest: ${relativePath}`);
    }
  }
  if (!runtime.variants?.includes('cpu')) {
    throw new Error('The bundled CrispASR runtime has no CPU build');
  }
  const vulkanLoader = path.join(
    process.env['SystemRoot'] ?? 'C:\\Windows',
    'System32',
    'vulkan-1.dll',
  );
  for (const variant of runtime.variants) {
    if (variant === 'vulkan' && !fs.existsSync(vulkanLoader)) {
      console.log('Skipped the CrispASR Vulkan startup check: no Vulkan driver on this machine.');
      continue;
    }
    const binaryPath = requireInside(
      `${runtime.rootRelativePath}/${variant}/${runtime.binaryName}`,
    );
    const check = spawnSync(binaryPath, ['--help'], {
      env: controlledEnv,
      encoding: 'utf8',
      timeout: 30_000,
    });
    const output = `${check.stdout ?? ''}${check.stderr ?? ''}`;
    if (check.error || !output.includes('--model')) {
      throw new Error(
        `Bundled CrispASR ${variant} build failed its startup check: ${check.error?.message || output}`,
      );
    }
  }
}

function verifyVoxpocketRuntime() {
  const runtime = manifest.voxpocketRuntime;
  if (!runtime) return;
  if (runtime.schemaVersion === 2) {
    verifyVoxpocketVariants(runtime);
    return;
  }
  const binaryPath = requireInside(runtime.binaryRelativePath);
  const stat = fs.lstatSync(binaryPath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(
      `VoxPocket runtime binary is not a regular file: ${runtime.binaryRelativePath}`,
    );
  }
  if (sha256File(binaryPath) !== runtime.binarySha256) {
    throw new Error('Staged VoxPocket runtime binary does not match its pinned digest');
  }
  for (const relativePath of runtime.licenseRelativePaths ?? []) {
    requireInside(relativePath);
  }
  const check = spawnSync(binaryPath, ['--help'], {
    env: controlledEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (check.error || check.status !== 0) {
    throw new Error(
      `Bundled VoxPocket runtime failed its startup check: ${check.stderr || check.error?.message || check.stdout}`,
    );
  }
}

function verifyProviderSandbox() {
  if (manifest.target !== 'win32-x64') return;
  const sandbox = manifest.windowsProviderSandbox;
  if (!sandbox) {
    throw new Error('The Windows x64 runtime must include the provider sandbox helper');
  }
  const helperPath = requireInside(sandbox.binaryRelativePath);
  const stat = fs.lstatSync(helperPath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Staged provider sandbox helper is not a regular file');
  }
  if (sha256File(helperPath) !== sandbox.binarySha256) {
    throw new Error('Staged provider sandbox helper does not match its pinned digest');
  }
  const allowed = path.join(scratch, 'provider-sandbox-allowed');
  const home = path.join(allowed, 'home');
  const tmp = path.join(allowed, 'tmp');
  const appData = path.join(home, 'AppData', 'Roaming');
  const localAppData = path.join(home, 'AppData', 'Local');
  for (const dir of [home, tmp, appData, localAppData]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const denied = path.join(scratch, 'provider-sandbox-denied.txt');
  fs.writeFileSync(denied, 'outside-sandbox');
  const nodeExe = inRuntime('node', 'node.exe');
  const specPath = path.join(scratch, 'provider-sandbox-spec.json');
  fs.writeFileSync(
    specPath,
    `${JSON.stringify(
      {
        app_container: 'Kator.Verify',
        executable: nodeExe,
        args: [
          '-e',
          `const fs=require('node:fs');const denied=${JSON.stringify(denied)};fs.writeFileSync(${JSON.stringify(path.join(allowed, 'written.txt'))},'sandbox-ok');let readResult='unexpected';try{fs.readFileSync(denied);readResult='LEAK'}catch(e){readResult=e.code||'ERR'}process.stdout.write(JSON.stringify({readResult}));`,
        ],
        cwd: allowed,
        env: {
          SystemRoot: process.env['SystemRoot'] ?? 'C:\\Windows',
          windir: process.env['windir'] ?? 'C:\\Windows',
          ComSpec: process.env['ComSpec'] ?? 'C:\\Windows\\System32\\cmd.exe',
          PATHEXT: '.EXE;.CMD;.BAT;.COM',
          PATH: path.dirname(nodeExe),
          HOME: home,
          USERPROFILE: home,
          TEMP: tmp,
          TMP: tmp,
          APPDATA: appData,
          LOCALAPPDATA: localAppData,
          LANG: 'C.UTF-8',
        },
        grants: [
          { path: allowed, access: 'rw' },
          { path: nodeExe, access: 'rx' },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const run = spawnSync(helperPath, ['--spec', specPath], {
    env: controlledEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (run.status !== 0) {
    throw new Error(
      `Bundled provider sandbox helper failed to launch Node inside AppContainer: ${run.stderr || run.error?.message || run.stdout}`,
    );
  }
  let output;
  try {
    output = JSON.parse(run.stdout);
  } catch {
    throw new Error('Bundled provider sandbox helper produced unexpected output');
  }
  if (output.readResult !== 'EPERM') {
    throw new Error('AppContainer did not deny an ungranted host file read');
  }
  if (fs.readFileSync(path.join(allowed, 'written.txt'), 'utf8') !== 'sandbox-ok') {
    throw new Error('AppContainer could not write inside its granted sandbox directory');
  }
}

function verifyGit() {
  if (!manifest.bundledTools?.git) return;
  const gitExecutable = inRuntime('git', 'cmd', process.platform === 'win32' ? 'git.exe' : 'git');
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
  // The remaining commands project history uses, plus the repack that Git starts on its own.
  if (gitRun(['ls-tree', '-r', '--name-only', 'HEAD']) !== '.gitignore') {
    throw new Error('Bundled Git did not list the checkpoint files');
  }
  fs.writeFileSync(path.join(repo, '.gitignore'), 'changed\n');
  if (!gitRun(['status', '--porcelain'])) throw new Error('Bundled Git missed a changed file');
  gitRun(['checkout', 'HEAD', '--', '.gitignore']);
  gitRun(['gc', '--quiet']);
  if (gitRun(['show', 'HEAD:.gitignore']) !== 'media/' || gitRun(['status', '--porcelain'])) {
    throw new Error('Bundled Git did not restore the checkpoint');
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
  verifySpeechWorker();
  verifyVoxpocketRuntime();
  verifyWhisperRuntime();
  verifyCrispasrRuntime();
  verifyProviderSandbox();
  await verifyServer();
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
