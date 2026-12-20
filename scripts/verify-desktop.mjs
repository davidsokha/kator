import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRuntimePath } from './runtime-components.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const executable = path.resolve(
  process.argv[2] ??
    path.join(repoRoot, 'apps', 'desktop', 'src-tauri', 'target', 'debug', 'kator-desktop.exe'),
);
const runtimeRoot = path.resolve(process.argv[3] ?? path.join(repoRoot, 'build', 'runtime'));

if (process.platform !== 'win32') {
  throw new Error('The desktop shell verification script currently targets Windows x64 first.');
}
if (!fs.existsSync(executable)) {
  throw new Error(
    `Desktop executable not found: ${executable}. Build it with "pnpm desktop:build".`,
  );
}
if (!fs.existsSync(path.join(runtimeRoot, 'runtime-manifest.json'))) {
  throw new Error(`Runtime not found at ${runtimeRoot}. Run "pnpm package:runtime" first.`);
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(runtimeRoot, 'runtime-manifest.json'), 'utf8'),
);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-desktop-verify-'));

function powershell(script, env = {}) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 20_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `PowerShell failed: ${result.stderr || result.stdout || result.error?.message}`,
    );
  }
  return result.stdout.trim();
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate a WebView debugging port'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForWebview(debugPort) {
  let target = null;
  for (let attempt = 0; attempt < 150 && !target; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(debugPort)}/json`);
      if (response.ok) {
        const targets = await response.json();
        target =
          targets.find(
            (candidate) =>
              candidate.type === 'page' &&
              typeof candidate.url === 'string' &&
              /^http:\/\/127\.0\.0\.1:\d+/.test(candidate.url) &&
              typeof candidate.webSocketDebuggerUrl === 'string',
          ) ?? null;
      }
    } catch {
      // WebView2 has not opened the remote debugging endpoint yet.
    }
    if (!target) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('WebView2 page target did not appear');

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebView2 CDP connection timed out')), 5000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('WebView2 CDP connection failed'));
    });
  });
  let nextId = 0;
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => reject(new Error('WebView2 evaluation timed out')), 5000);
      const onMessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id !== id) return;
        clearTimeout(timer);
        socket.removeEventListener('message', onMessage);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result?.result?.value);
      };
      socket.addEventListener('message', onMessage);
      socket.send(
        JSON.stringify({
          id,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      );
    });
  try {
    let state = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      state = await evaluate(`({
        connection: window.__KATOR_BOOTSTRAP__ ?? null,
        connected: document.body.innerText.includes('Create project') && document.querySelectorAll('input').length > 0
      })`);
      if (state?.connected && state.connection?.token && state.connection?.serverUrl) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!state?.connected || !state.connection?.token || !state.connection?.serverUrl) {
      throw new Error('The Tauri WebView did not connect through the injected bootstrap');
    }
    return state.connection;
  } finally {
    socket.close();
  }
}

async function waitForSidecarPid(appPid, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const output = powershell(
      `$children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$env:KATOR_VERIFY_APP_PID AND Name='node.exe'" | Select-Object -ExpandProperty ProcessId; $children -join ','`,
      { KATOR_VERIFY_APP_PID: String(appPid) },
    );
    const first = output
      .split(',')
      .map((value) => Number.parseInt(value.trim(), 10))
      .find((value) => Number.isInteger(value) && value > 0);
    if (first) return first;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('No supervised node.exe sidecar process was found');
}

async function launch(stateDir) {
  const debugPort = await freePort();
  const child = spawn(executable, [], {
    cwd: repoRoot,
    env: {
      ...process.env,
      KATOR_RUNTIME_ROOT: runtimeRoot,
      KATOR_STATE_DIR: stateDir,
      KATOR_PROJECTS_DIR: path.join(scratch, 'projects'),
      KATOR_MEDIA_ROOTS: scratch,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${String(debugPort)}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  return { child, debugPort, stderr: () => stderr };
}

async function waitForExit(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Desktop process did not exit in time'));
    }, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function sha256(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function api(connection, method, endpoint, body) {
  const response = await fetch(`${connection.serverUrl}${endpoint}`, {
    method,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${endpoint} failed (${String(response.status)}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

function createSyntheticClip() {
  const mediaDir = path.join(scratch, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const clip = path.join(mediaDir, 'desktop-input.mp4');
  const ffmpeg = resolveRuntimePath(runtimeRoot, manifest, 'ffmpeg/bin/ffmpeg.exe');
  const result = spawnSync(
    ffmpeg,
    [
      '-hide_banner',
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x180:rate=30:duration=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100:duration=1',
      '-map',
      '0:v',
      '-map',
      '1:a',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '1',
      '-g',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-shortest',
      clip,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  if (result.status !== 0) {
    throw new Error(`Bundled FFmpeg could not create the synthetic clip: ${result.stderr}`);
  }
  return clip;
}

async function verifyMediaWorkflow(connection) {
  const clip = createSyntheticClip();
  const originalHash = sha256(clip);
  const created = await api(connection, 'POST', '/api/library/create', {
    name: 'Desktop Media Check',
    width: 640,
    height: 360,
  });
  const projectId = created.projectId;
  const snapshot = await api(connection, 'GET', `/api/projects/${encodeURIComponent(projectId)}`);
  const imported = await api(
    connection,
    'POST',
    `/api/projects/${encodeURIComponent(projectId)}/media`,
    {
      requestId: 'desktop-import-1',
      baseRevision: snapshot.metadata.activeRevision,
      paths: [clip],
    },
  );
  const asset = imported.result.metadata.assets[0];
  const importedRevision = imported.result.metadata.activeRevision;
  if (!asset) throw new Error('The desktop sidecar did not register the imported clip');
  const inserted = await api(
    connection,
    'POST',
    `/api/projects/${encodeURIComponent(projectId)}/commands`,
    {
      projectId,
      baseRevision: importedRevision,
      requestId: 'desktop-insert-1',
      actor: 'human',
      commands: [
        {
          kind: 'insertClip',
          clipId: 'clip-desktop-1',
          mediaId: asset.assetId,
          trackId: 'v1',
          at: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
          sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
          sourceOut: asset.duration,
        },
      ],
    },
  );
  const edited = await api(
    connection,
    'POST',
    `/api/projects/${encodeURIComponent(projectId)}/commands`,
    {
      projectId,
      baseRevision: inserted.revisionId,
      requestId: 'desktop-trim-1',
      actor: 'human',
      commands: [
        {
          kind: 'trim',
          clipId: 'clip-desktop-1',
          sourceIn: { ticks: '0', rateNumerator: 30, rateDenominator: 1 },
          sourceOut: { ticks: '15', rateNumerator: 30, rateDenominator: 1 },
        },
      ],
    },
  );
  const startedExport = await api(
    connection,
    'POST',
    `/api/projects/${encodeURIComponent(projectId)}/export`,
    { baseRevision: edited.revisionId, outputFilename: 'desktop-check.mp4' },
  );
  let exportJob = null;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    exportJob = await api(
      connection,
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/export/${encodeURIComponent(startedExport.jobId)}`,
    );
    if (
      exportJob.status === 'completed' ||
      exportJob.status === 'failed' ||
      exportJob.status === 'cancelled'
    ) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (
    exportJob?.status !== 'completed' ||
    !exportJob.outputPath ||
    !fs.existsSync(exportJob.outputPath)
  ) {
    throw new Error(`Desktop export did not complete: ${JSON.stringify(exportJob)}`);
  }
  if (fs.statSync(exportJob.outputPath).size <= 0) throw new Error('Desktop export is empty');
  if (sha256(clip) !== originalHash) throw new Error('The imported original was modified');
  const probe = spawnSync(
    resolveRuntimePath(runtimeRoot, manifest, 'ffmpeg/bin/ffprobe.exe'),
    [
      '-v',
      'error',
      '-show_entries',
      'format=format_name,duration',
      '-of',
      'json',
      exportJob.outputPath,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );
  if (probe.status !== 0 || !probe.stdout.includes('mp4')) {
    throw new Error(`Exported file did not probe as MP4: ${probe.stderr || probe.stdout}`);
  }
  console.log(
    `Desktop media workflow: imported, inserted, trimmed, saved revision ${edited.revisionId} and exported ${path.basename(exportJob.outputPath)} with bundled tools.`,
  );
  const currentLibrary = await api(connection, 'GET', '/api/library');
  return { projectPath: currentLibrary.projectPath, projectId, revisionId: edited.revisionId };
}

async function closeWindow(appPid, child) {
  powershell(
    `$p = Get-Process -Id $env:KATOR_VERIFY_APP_PID -ErrorAction Stop; for ($i = 0; $i -lt 100 -and $p.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 100; $p.Refresh() }; if ($p.MainWindowHandle -eq 0) { throw 'Desktop window did not appear' }; if (-not $p.CloseMainWindow()) { throw 'CloseMainWindow failed' }`,
    { KATOR_VERIFY_APP_PID: String(appPid) },
  );
  await waitForExit(child);
}

async function verifyGracefulShutdown() {
  const stateDir = path.join(scratch, 'graceful-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const { child, debugPort, stderr } = await launch(stateDir);
  const appPid = child.pid;
  let nodePid = null;
  try {
    const connection = await waitForWebview(debugPort);
    if (!connection.token || !/^http:\/\/127\.0\.0\.1:\d+$/.test(connection.serverUrl)) {
      throw new Error('The desktop shell did not receive an authenticated loopback connection');
    }
    if (fs.existsSync(path.join(stateDir, 'connection.json'))) {
      throw new Error('Desktop mode wrote a shared connection.json file');
    }
    const health = await fetch(`${connection.serverUrl}/health`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (health.status !== 200) {
      throw new Error(`Sidecar health check failed (${String(health.status)})`);
    }
    const index = await fetch(`${connection.serverUrl}/`);
    if (index.status !== 200 || !(await index.text()).includes('<div id="root"></div>')) {
      throw new Error('The desktop sidecar did not serve the built editor');
    }
    const bootstrap = await fetch(`${connection.serverUrl}/__kator-dev-server/connection.json`);
    if (bootstrap.status !== 404) {
      throw new Error(
        `Tauri sidecar exposed HTTP connection bootstrap (${String(bootstrap.status)})`,
      );
    }
    console.log('WebView connected through the private handoff with HTTP bootstrap disabled.');
    const workflow = await verifyMediaWorkflow(connection);
    nodePid = await waitForSidecarPid(appPid);
    if (!isAlive(nodePid)) throw new Error('Sidecar was not alive before close');

    // Close the window like a user clicking the title-bar X.
    await closeWindow(appPid, child);
    if (isAlive(nodePid)) {
      throw new Error(`Sidecar process ${String(nodePid)} survived window close`);
    }
    if (fs.existsSync(path.join(stateDir, 'connection.json'))) {
      throw new Error('Desktop mode wrote a shared connection.json file');
    }
    console.log('Graceful window close: desktop exited and the sidecar process tree was reaped.');
    return { stateDir, ...workflow };
  } catch (error) {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (nodePid && isAlive(nodePid)) {
      try {
        process.kill(nodePid, 'SIGKILL');
      } catch {
        // Best-effort cleanup of the test process.
      }
    }
    const details = stderr().trim();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}${details ? `\n${details}` : ''}`,
    );
  }
}

async function verifyReopen({ stateDir, projectPath, revisionId }) {
  const { child, debugPort, stderr } = await launch(stateDir);
  const appPid = child.pid;
  let nodePid = null;
  try {
    const connection = await waitForWebview(debugPort);
    const library = await api(connection, 'GET', '/api/library');
    if (!library.projects.some((item) => item.path === projectPath && item.available)) {
      throw new Error('The saved project is missing from the recent library after restart');
    }
    const opened = await api(connection, 'POST', '/api/library/open', { path: projectPath });
    const snapshot = await api(
      connection,
      'GET',
      `/api/projects/${encodeURIComponent(opened.projectId)}`,
    );
    const clips = snapshot.document.tracks.flatMap((track) => track.clips.map((clip) => clip.id));
    if (!clips.includes('clip-desktop-1') || snapshot.metadata.activeRevision !== revisionId) {
      throw new Error('Reopened project did not retain its saved clip and revision');
    }
    nodePid = await waitForSidecarPid(appPid);
    await closeWindow(appPid, child);
    if (isAlive(nodePid)) throw new Error('Sidecar survived close after reopen');
    console.log(`Reopen: saved project and clip restored at ${revisionId} after restart.`);
  } catch (error) {
    if (child.exitCode === null) child.kill('SIGKILL');
    if (nodePid && isAlive(nodePid)) {
      try {
        process.kill(nodePid, 'SIGKILL');
      } catch {
        // Best-effort cleanup.
      }
    }
    const details = stderr().trim();
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}${details ? `\n${details}` : ''}`,
    );
  }
}

async function verifyCrashCleanup() {
  const stateDir = path.join(scratch, 'crash-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const { child } = await launch(stateDir);
  const appPid = child.pid;
  let nodePid = null;
  try {
    nodePid = await waitForSidecarPid(appPid);
    powershell(`Stop-Process -Id $env:KATOR_VERIFY_APP_PID -Force`, {
      KATOR_VERIFY_APP_PID: String(appPid),
    });
    await waitForExit(child, 10_000).catch(() => {});
    for (let i = 0; i < 50 && isAlive(nodePid); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (isAlive(nodePid)) {
      throw new Error(`Sidecar process ${String(nodePid)} survived a simulated shell crash`);
    }
    console.log('Simulated shell crash: Windows Job Object reaped the sidecar process tree.');
  } finally {
    if (nodePid && isAlive(nodePid)) {
      try {
        process.kill(nodePid, 'SIGKILL');
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

try {
  const reopened = await verifyGracefulShutdown();
  await verifyReopen(reopened);
  await verifyCrashCleanup();
  console.log(`Desktop shell verified: ${executable}`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
