import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

async function waitForConnection(stateDir, timeoutMs = 25_000) {
  const connectionFile = path.join(stateDir, 'connection.json');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(connectionFile)) {
      try {
        return { connectionFile, connection: JSON.parse(fs.readFileSync(connectionFile, 'utf8')) };
      } catch {
        // The server writes the file atomically; retry if a reader catches a transient state.
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for sidecar connection file: ${connectionFile}`);
}

function sidecarPid(appPid) {
  const output = powershell(
    `$children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$env:KATOR_VERIFY_APP_PID AND Name='node.exe'" | Select-Object -ExpandProperty ProcessId; $children -join ','`,
    { KATOR_VERIFY_APP_PID: String(appPid) },
  );
  const first = output
    .split(',')
    .map((value) => Number.parseInt(value.trim(), 10))
    .find((value) => Number.isInteger(value) && value > 0);
  return first ?? null;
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

async function waitForWebview(debugPort, serverUrl) {
  let target = null;
  for (let attempt = 0; attempt < 100 && !target; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${String(debugPort)}/json`);
      if (response.ok) {
        const targets = await response.json();
        target =
          targets.find(
            (candidate) =>
              candidate.type === 'page' &&
              typeof candidate.url === 'string' &&
              candidate.url.startsWith(serverUrl) &&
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
    let connected = false;
    for (let attempt = 0; attempt < 100 && !connected; attempt += 1) {
      connected = Boolean(
        await evaluate(
          "document.body.innerText.includes('Create project') && document.querySelectorAll('input').length > 0",
        ),
      );
      if (!connected) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!connected) {
      throw new Error('The Tauri WebView did not connect through the injected bootstrap');
    }
  } finally {
    socket.close();
  }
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
      KATOR_MEDIA_ROOTS: path.join(scratch, 'projects'),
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

async function verifyGracefulShutdown() {
  const stateDir = path.join(scratch, 'graceful-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const { child, debugPort, stderr } = await launch(stateDir);
  let appPid = child.pid;
  let nodePid = null;
  try {
    const { connectionFile, connection } = await waitForConnection(stateDir);
    if (!connection.token || !/^http:\/\/127\.0\.0\.1:\d+$/.test(connection.serverUrl)) {
      throw new Error('The desktop sidecar did not produce an authenticated loopback connection');
    }
    const health = await fetch(`${connection.serverUrl}/health`, {
      headers: { authorization: `Bearer ${connection.token}` },
    });
    if (health.status !== 200)
      throw new Error(`Sidecar health check failed (${String(health.status)})`);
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
    await waitForWebview(debugPort, connection.serverUrl);
    console.log('WebView connected through the injected bootstrap with HTTP bootstrap disabled.');
    nodePid = sidecarPid(appPid);
    if (!nodePid) throw new Error('No supervised node.exe sidecar process was found');
    if (!isAlive(nodePid)) throw new Error('Sidecar was not alive before close');

    // Wait for the WebView window to exist, then close it like a user clicking the title-bar X.
    powershell(
      `$p = Get-Process -Id $env:KATOR_VERIFY_APP_PID -ErrorAction Stop; for ($i = 0; $i -lt 100 -and $p.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 100; $p.Refresh() }; if ($p.MainWindowHandle -eq 0) { throw 'Desktop window did not appear' }; if (-not $p.CloseMainWindow()) { throw 'CloseMainWindow failed' }`,
      { KATOR_VERIFY_APP_PID: String(appPid) },
    );
    await waitForExit(child);
    if (isAlive(nodePid))
      throw new Error(`Sidecar process ${String(nodePid)} survived window close`);
    if (fs.existsSync(connectionFile)) {
      throw new Error('Connection file was not removed after graceful shutdown');
    }
    console.log('Graceful window close: desktop exited and the sidecar process tree was reaped.');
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

async function verifyCrashCleanup() {
  const stateDir = path.join(scratch, 'crash-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const { child } = await launch(stateDir);
  const appPid = child.pid;
  let nodePid = null;
  try {
    await waitForConnection(stateDir);
    nodePid = sidecarPid(appPid);
    if (!nodePid) throw new Error('No supervised node.exe sidecar process was found');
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
  await verifyGracefulShutdown();
  await verifyCrashCleanup();
  console.log(`Desktop shell verified: ${executable}`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
