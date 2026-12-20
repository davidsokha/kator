// Updates a real installation from a local server, through the same commands Settings uses.
//   pnpm desktop:release:stage && node tools/benchmarks/split-update/update-e2e.mjs
// The product has its own name, identifier and executable, so an installed Kator is not touched.
// It uses debug builds, because only those accept a local feed and a test key.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  packComponent,
  updateFeed,
  updateInstallerHooks,
} from '../../../scripts/release-files.mjs';
import { componentDigest } from '../../../scripts/runtime-components.mjs';

const PRODUCT = 'Kator Update Test';
const IDENTIFIER = 'app.kator.updatetest';
const BINARY = 'kator-update-test';
const UNINSTALL_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${PRODUCT}`;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tauriDir = path.join(repoRoot, 'apps/desktop/src-tauri');
const staged = path.join(repoRoot, 'build/desktop');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-update-e2e-'));
const installDir = path.join(work, 'install');
const at = (file) => path.join(installDir, file);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const posix = (file) => file.split(path.sep).join('/');

let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
}
async function until(test, timeout) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const value = await test();
    if (value) return value;
  }
  return null;
}
function tauri(args, env = process.env) {
  const cli = path.join(repoRoot, 'node_modules/@tauri-apps/cli/tauri.js');
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, env });
  if (result.status !== 0) throw new Error(`tauri ${args[0]} failed\n${result.stderr}`);
}
function processes() {
  const script = `Get-CimInstance Win32_Process -Filter "Name='${BINARY}.exe'" | ForEach-Object { $_.ProcessId }`;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
  });
  return output.split(/\s+/).filter(Boolean).map(Number);
}
function registeredVersion() {
  const { stdout } = spawnSync('reg', ['query', UNINSTALL_KEY, '/v', 'DisplayVersion'], {
    encoding: 'utf8',
  });
  return /REG_SZ\s+(\S+)/.exec(stdout)?.[1];
}
/** Presses Yes in the message box of the app under test. */
function answerYes() {
  const script = `
Add-Type -Namespace Test -Name Win -MemberDefinition '
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string c, string t);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr w, uint m, IntPtr a, IntPtr b);'
foreach ($i in 1..120) {
  $box = [Test.Win]::FindWindowW('#32770', '${PRODUCT}')
  if ($box -ne [IntPtr]::Zero) { [Test.Win]::PostMessageW($box, 0x111, [IntPtr]6, [IntPtr]0); exit 0 }
  Start-Sleep -Milliseconds 250
}
exit 1`;
  return spawnSync('powershell.exe', ['-NoProfile', '-Command', script]).status === 0;
}
const stopAll = () => spawnSync('taskkill', ['/f', '/t', '/im', `${BINARY}.exe`]);

function build(version, runtime, hooks, withComponents) {
  const config = path.join(work, `${version}.json`);
  fs.writeFileSync(
    config,
    JSON.stringify({
      productName: PRODUCT,
      identifier: IDENTIFIER,
      mainBinaryName: BINARY,
      version,
      bundle: {
        resources: {
          '../../../build/runtime/': null,
          [`${posix(runtime)}/`]: 'runtime/',
          ...(withComponents
            ? { [`${posix(path.join(staged, 'kator-components'))}/`]: 'kator-components/' }
            : {}),
        },
        windows: {
          allowDowngrades: false,
          nsis: { installerHooks: hooks, compression: withComponents ? 'none' : 'lzma' },
        },
      },
    }),
  );
  tauri(['build', '--debug', '--ci', '--config', config]);
  const output = path.join(work, `${version}.exe`);
  const built = path.join(tauriDir, `target/debug/bundle/nsis/${PRODUCT}_${version}_x64-setup.exe`);
  fs.copyFileSync(built, output);
  return output;
}

/** Serves the feed and files. `mode` damages or slows component downloads. */
function serve(files) {
  const state = { mode: 'normal', requests: [] };
  const server = http.createServer(async (req, res) => {
    const name = path.posix.basename(req.url);
    state.requests.push({ name, range: req.headers.range ?? null });
    let body = files[name];
    if (!body) return res.writeHead(404).end();
    const component = name.endsWith('.zst');
    if (component && state.mode === 'damaged') {
      body = Buffer.from(body);
      body[body.length >> 1] ^= 0xff;
    }
    const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
    const headers = { 'content-length': body.length - start };
    if (start) headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    res.writeHead(start ? 206 : 200, headers);
    if (!component || state.mode !== 'slow') return res.end(body.subarray(start));
    for (let offset = start; offset < body.length && !res.destroyed; offset += 65_536) {
      res.write(body.subarray(offset, offset + 65_536));
      await sleep(60);
    }
    res.end();
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })),
  );
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Runs commands in the app window, as the Settings page does. */
async function connect(port) {
  const target = await until(async () => {
    const pages = await fetch(`http://127.0.0.1:${port}/json`)
      .then((response) => response.json())
      .catch(() => []);
    return pages.find((page) => page.type === 'page' && page.url.startsWith('http://127.0.0.1:'));
  }, 40_000);
  if (!target) throw new Error('The app window did not open');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let id = 0;
  const evaluate = (expression) =>
    new Promise((resolve, reject) => {
      const call = (id += 1);
      const timer = setTimeout(() => reject(new Error('No answer from the app')), 60_000);
      const listener = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== call) return;
        clearTimeout(timer);
        socket.removeEventListener('message', listener);
        resolve(message.result?.result?.value);
      };
      socket.addEventListener('message', listener);
      const params = { expression, awaitPromise: true, returnByValue: true };
      socket.send(JSON.stringify({ id: call, method: 'Runtime.evaluate', params }));
    });
  const ready = `Boolean(window.__TAURI__ && document.querySelector('button'))`;
  if (!(await until(() => evaluate(ready), 20_000))) throw new Error('The editor did not load');
  return {
    invoke: (command) =>
      evaluate(`window.__TAURI__.core.invoke('${command}').catch((e) => ({ refused: String(e) }))`),
    send: (command) => evaluate(`void window.__TAURI__.core.invoke('${command}')`),
  };
}

const manifestPath = path.join(staged, 'runtime/runtime-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
let server;
try {
  if (spawnSync('reg', ['query', UNINSTALL_KEY]).status === 0) {
    throw new Error(`${PRODUCT} is already installed; uninstall it first`);
  }
  // Version 2 changes the app and one tool.
  const oldTool = manifest.components['workers/whisper'];
  const toolSource = path.join(work, 'tool');
  fs.cpSync(path.join(staged, 'kator-components', oldTool), toolSource, { recursive: true });
  fs.writeFileSync(path.join(toolSource, 'changed.txt'), 'version 2');
  const newTool = `workers-whisper-${componentDigest(toolSource)}`;
  const components = { ...manifest.components, 'workers/whisper': newTool };
  const stageRuntime = (appVersion, map) => {
    const directory = path.join(work, `runtime-${appVersion}`);
    fs.cpSync(path.join(staged, 'runtime'), directory, { recursive: true });
    const text = JSON.stringify({ ...manifest, appVersion, dataFormat: 1, components: map });
    fs.writeFileSync(path.join(directory, 'runtime-manifest.json'), text);
    return directory;
  };
  const runtime1 = stageRuntime('1.0.0', manifest.components);
  const runtime2 = stageRuntime('1.1.0', components);
  const hooks = path.join(work, 'update-hooks.nsh');
  fs.writeFileSync(
    hooks,
    updateInstallerHooks(Object.values(components), path.join(tauriDir, 'nsis/update-hooks.nsh')),
  );
  const setup = build('1.0.0', runtime1, path.join(tauriDir, 'nsis/hooks.nsh'), true);
  const update = build('1.1.0', runtime2, hooks, false);

  const key = path.join(work, 'key');
  tauri(['signer', 'generate', '--ci', '-p', 'test', '-w', key]);
  tauri(['signer', 'sign', '--app-version', '1.1.0', update], {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY_PATH: key,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'test',
  });
  const archive = path.join(work, `${newTool}.pack.zst`);
  const packed = packComponent(toolSource, archive);
  const files = {
    'update.exe': fs.readFileSync(update),
    [path.basename(archive)]: fs.readFileSync(archive),
  };
  const served = await serve(files);
  server = served.server;
  const { state, port } = served;
  const base = `http://127.0.0.1:${port}`;
  const entry = (folder) =>
    folder === newTool
      ? { folder, url: `${base}/${path.basename(archive)}`, ...packed }
      : { folder, url: `${base}/not-needed.zst`, size: 1, sha256: '0'.repeat(64) };
  files['latest.json'] = Buffer.from(
    JSON.stringify(
      updateFeed({
        version: '1.1.0',
        notes: '',
        date: new Date().toISOString(),
        url: `${base}/update.exe`,
        signature: fs.readFileSync(`${update}.sig`, 'utf8').trim(),
        size: files['update.exe'].length,
        components: Object.fromEntries(
          Object.entries(components).map(([name, folder]) => [name, entry(folder)]),
        ),
      }),
    ),
  );
  console.log(`Built both versions; tool download ${(packed.size / 1e6).toFixed(1)} MB`);

  spawnSync(setup, [`/S /NS /D=${installDir}`], { windowsVerbatimArguments: true });
  check('version 1 installs', fs.existsSync(at(`${BINARY}.exe`)));
  fs.mkdirSync(at('projects'));
  fs.writeFileSync(at('projects/film.html'), 'user data');

  const debugPort = await freePort();
  const stateDir = path.join(work, 'state');
  const launch = () =>
    spawn(at(`${BINARY}.exe`), [], {
      stdio: 'ignore',
      env: {
        ...process.env,
        KATOR_STATE_DIR: stateDir,
        KATOR_UPDATE_FEED_URL: `${base}/latest.json`,
        KATOR_UPDATE_PUBLIC_KEY: fs.readFileSync(`${key}.pub`, 'utf8').trim(),
        WEBVIEW2_USER_DATA_FOLDER: path.join(work, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
      },
    });
  const app = launch();
  const exited = new Promise((resolve) => app.once('exit', resolve));
  const { invoke, send } = await connect(debugPort);
  const phase = (wanted, timeout = 60_000) =>
    until(async () => {
      const status = await invoke('update_status');
      return status.phase === wanted ? status : null;
    }, timeout);

  const initial = await invoke('update_status');
  check(
    'the installed app supports updates and has made no request',
    initial.supported && initial.phase === 'idle' && state.requests.length === 0,
    initial.refused,
  );
  const exportCommand = await invoke('pick_export_file');
  check(
    'the export dialog command is allowed',
    /title|filename/.test(exportCommand?.refused ?? ''),
    exportCommand?.refused,
  );

  const found = await invoke('update_check');
  const expected = files['update.exe'].length + packed.size;
  check(
    'a check finds version 2 and counts only the changed tool',
    found.phase === 'available' && found.version === '1.1.0' && found.totalBytes === expected,
    `${(found.totalBytes / 1e6).toFixed(1)} MB`,
  );
  check('a check downloads nothing', state.requests.length === 1);

  const hasTool = () => fs.existsSync(at(`kator-components/${newTool}`));
  state.mode = 'damaged';
  await invoke('update_download');
  const refused = await phase('available');
  check(
    'a damaged tool is refused and nothing is added',
    refused?.error === 'invalid' && !hasTool(),
    refused?.error,
  );

  state.mode = 'slow';
  await invoke('update_download');
  const partial = path.join(stateDir, 'updates', path.basename(archive));
  const started = () => fs.existsSync(partial) && fs.statSync(partial).size > 500_000;
  await until(started, 30_000);
  const cancelled = await invoke('update_cancel');
  await sleep(500);
  check('a download can be cancelled', cancelled.phase === 'available' && started() && !hasTool());

  state.mode = 'normal';
  state.requests.length = 0;
  await invoke('update_download');
  const ready = await phase('ready');
  check('the next download continues the partial file', Boolean(state.requests[0]?.range));
  check(
    'the verified tool is unpacked and the archive removed',
    hasTool() && !fs.existsSync(partial),
  );
  check(
    'the old version still runs until the user restarts',
    Boolean(ready) && app.exitCode === null,
  );

  await send('update_install');
  await Promise.race([exited, sleep(30_000)]);
  check('installing closes the app', app.exitCode === 0, `exit ${app.exitCode}`);
  const updated = await until(
    () =>
      fs.existsSync(at('runtime/runtime-manifest.json')) &&
      fs.readFileSync(at('runtime/runtime-manifest.json'), 'utf8').includes(newTool) &&
      registeredVersion() === '1.1.0',
    60_000,
  );
  check('version 2 replaces version 1', Boolean(updated));
  check('Kator opens again', Boolean(await until(() => processes().length > 0, 30_000)));
  check(
    'every tool version 2 needs is present',
    Object.values(components).every((folder) => fs.existsSync(at(`kator-components/${folder}`))),
  );

  // The app that the installer opened has no test settings, so continue in one that has them.
  const reopen = async () => {
    stopAll();
    await until(() => processes().length === 0, 10_000);
    launch();
    return connect(debugPort);
  };
  const tool = (folder) => fs.existsSync(at(`kator-components/${folder}`));
  const second = await reopen();
  const offered = (await second.invoke('update_status')).previous;
  check('version 2 offers to go back to version 1', offered?.version === '1.0.0');
  await sleep(3_000);
  check('version 2 keeps the tools of both versions', tool(oldTool) && tool(newTool));

  // Used below to fail a start of the same version.
  const copy = path.join(work, 'version-2');
  stopAll();
  await until(() => processes().length === 0, 10_000);
  fs.cpSync(installDir, copy, { recursive: true });

  const third = await reopen();
  await third.send('update_rollback');
  const isVersion1 = () =>
    fs.existsSync(at('runtime/runtime-manifest.json')) &&
    JSON.parse(fs.readFileSync(at('runtime/runtime-manifest.json'), 'utf8')).appVersion ===
      '1.0.0' &&
    registeredVersion() === '1.0.0';
  check('going back restores version 1 in Windows too', Boolean(await until(isVersion1, 60_000)));
  // The old window closes first, so wait until the new one answers with its own version.
  const askVersion = async () => {
    const { invoke: ask } = await connect(debugPort);
    return ask('update_status');
  };
  const back = await until(async () => {
    const status = await Promise.race([askVersion().catch(() => null), sleep(10_000)]);
    return status?.currentVersion === '1.0.0' ? status : null;
  }, 90_000);
  check('version 1 opens by itself', Boolean(back), `previous ${JSON.stringify(back?.previous)}`);
  const cleaned = await until(
    () => !tool(newTool) && !fs.existsSync(at('kator-discarded')),
    30_000,
  );
  check(
    'version 1 removes version 2 and keeps its own tools',
    Boolean(cleaned) && Object.values(manifest.components).every(tool),
  );
  check('user data survives going back', fs.existsSync(at('projects/film.html')));

  stopAll();
  await until(() => processes().length === 0, 10_000);
  fs.rmSync(installDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  fs.renameSync(copy, installDir);
  fs.writeFileSync(at('runtime/apps/server/dist/kator.js'), 'process.exit(1);');
  launch();
  check('a version that cannot start asks to go back', answerYes());
  check('answering Yes restores version 1', Boolean(await until(isVersion1, 60_000)));
  const { invoke: ask } = await connect(debugPort);
  check('version 1 starts again', (await ask('update_status')).currentVersion === '1.0.0');
} finally {
  stopAll();
  await sleep(1_000);
  if (fs.existsSync(at('uninstall.exe'))) {
    spawnSync(at('uninstall.exe'), ['/S', `_?=${installDir}`], { windowsVerbatimArguments: true });
  }
  server?.closeAllConnections();
  server?.close();
  spawnSync('reg', ['delete', UNINSTALL_KEY, '/f']);
  spawnSync('reg', ['delete', `HKCU\\Software\\kator\\${PRODUCT}`, '/f']);
  // The restarted app has no test environment, so it used this identifier's own state folder.
  fs.rmSync(path.join(process.env.LOCALAPPDATA, IDENTIFIER), { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(failed ? `${failed} checks failed` : 'All checks passed');
process.exitCode = failed ? 1 : 0;
