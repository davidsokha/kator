// Split-update installer spike (docs/split-update-design.md). Windows only.
// Needs a release build of kator-desktop.exe and a staged build/runtime.
// Installs a throwaway product under its own name, registry key and folder, then uninstalls it.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packTools, updateInstallerHooks } from '../../../scripts/release-files.mjs';
import { componentDigest } from '../../../scripts/runtime-components.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const PRODUCT = 'Kator Update Spike';
const UNINSTALL_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${PRODUCT}`;
const PRODUCT_KEY = `HKCU\\Software\\kator\\${PRODUCT}`;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-split-update-'));
const bundleDir = path.join(repoRoot, 'apps/desktop/src-tauri/target/release/bundle/nsis');
const results = [];

function check(name, ok, detail = '') {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
}
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const registered = () =>
  spawnSync('reg', ['query', UNINSTALL_KEY], { stdio: 'ignore' }).status === 0;

/** A stand-in tool folder, named by its contents like the real ones. */
function tool(name) {
  const staging = path.join(work, 'tools', name);
  write(path.join(staging, 'tool.txt'), name);
  return `${name}-${componentDigest(staging)}`;
}

async function bundle(version, kind, components, prepared) {
  const root = path.join(work, `${kind}-${version}`);
  // The real app layer gives a realistic update size; components are small stand-ins.
  for (const part of ['apps', 'packages', 'node_modules', 'provider-sandbox', 'voice-presets']) {
    fs.cpSync(path.join(repoRoot, 'build/runtime', part), path.join(root, 'runtime', part), {
      recursive: true,
    });
  }
  write(path.join(root, 'runtime/runtime-manifest.json'), JSON.stringify({ version, components }));
  write(path.join(root, 'runtime', `only-in-${version}.js`), version);
  const resources = {
    '../../../build/runtime/': null,
    [`${path.join(root, 'runtime').replaceAll('\\', '/')}/`]: 'runtime/',
  };
  let hooks = path.join(repoRoot, 'apps/desktop/src-tauri/nsis/hooks.nsh');
  if (kind === 'full') {
    for (const folder of components) {
      const name = folder.slice(0, folder.lastIndexOf('-'));
      write(path.join(root, 'kator-components', folder, 'tool.txt'), name);
    }
    const archives = prepared ?? path.join(root, 'archives');
    if (!prepared) {
      await packTools({ desktopDir: root, outDir: archives, cacheDir: path.join(work, 'cache') });
    }
    const production = hooks;
    hooks = path.join(root, 'hooks.nsh');
    write(hooks, `!define KATOR_TOOL_ARCHIVES "${archives}"\n!include "${production}"\n`);
  } else {
    hooks = path.join(root, 'hooks.nsh');
    write(
      hooks,
      updateInstallerHooks(
        components,
        path.join(repoRoot, 'apps/desktop/src-tauri/nsis/update-hooks.nsh'),
      ),
    );
  }
  const config = path.join(root, 'tauri.json');
  write(
    config,
    JSON.stringify({
      productName: PRODUCT,
      version,
      identifier: 'app.kator.updatespike',
      bundle: {
        resources,
        windows: {
          allowDowngrades: false,
          nsis: {
            installerHooks: hooks,
            compression: kind === 'full' ? 'none' : 'lzma',
          },
        },
      },
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(repoRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
      'bundle',
      '--bundles',
      'nsis',
      '--config',
      config,
    ],
    { cwd: path.join(repoRoot, 'apps/desktop'), encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`bundle failed:\n${result.stdout}\n${result.stderr}`);
  const installer = path.join(work, `${kind}-${version}.exe`);
  const built = path.join(bundleDir, `${PRODUCT}_${version}_x64-setup.exe`);
  fs.copyFileSync(built, installer);
  fs.rmSync(built);
  console.log(
    `built ${kind} ${version}: ${(fs.statSync(installer).size / 1e6).toFixed(1)} MB (shell, app${kind === 'full' ? ', stand-in components' : ''})`,
  );
  return installer;
}

const run = (installer, dir, flags = '/S /UPDATE') =>
  spawnSync(installer, [`${flags} /NS /D=${dir}`], {
    windowsVerbatimArguments: true,
    timeout: 60_000,
  }).status;

async function uninstall(dir) {
  spawnSync(path.join(dir, 'uninstall.exe'), ['/S']);
  // The uninstaller copies itself to a temporary folder and returns at once.
  for (let i = 0; i < 100 && (registered() || fs.existsSync(path.join(dir, 'uninstall.exe'))); i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
}

if (registered()) throw new Error(`${PRODUCT} is already installed; uninstall it first`);
try {
  const [node1, node2, node3, ffmpeg] = ['node-a', 'node-b', 'node-c', 'ffmpeg-a'].map(tool);
  const v1 = await bundle('1.0.0', 'full', [node1, ffmpeg]);
  const v2 = await bundle('2.0.0', 'update', [node2, ffmpeg]);
  const v3 = await bundle('3.0.0', 'full', [node3, ffmpeg]);
  const dir = path.join(work, 'install');
  const at = (...parts) => path.join(dir, ...parts);
  const has = (...parts) => fs.existsSync(at(...parts));

  check(
    'full install succeeds',
    run(v1, dir, '/S') === 0 && has('kator-components', node1, 'tool.txt'),
  );
  // User data in the install folder, and a link that must never be followed.
  write(at('projects/mine.json'), 'keep');
  write(path.join(work, 'outside/original.mp4'), 'keep');
  fs.symlinkSync(path.join(work, 'outside'), at('kator-components/link'), 'junction');

  check(
    'update is refused while a component is missing, and nothing changes',
    run(v2, dir) !== 0 && has('runtime/only-in-1.0.0.js'),
  );
  write(at('kator-components', node2, 'tool.txt'), 'downloaded');

  const opened = run(v2, dir, '/KATORTEST');
  check(
    'update installer opened by hand stops before uninstalling',
    opened !== 0 && has('runtime/only-in-1.0.0.js') && has('kator-components', ffmpeg),
    `exit ${opened}`,
  );

  const locked = at('runtime/only-in-1.0.0.js');
  const holder = spawn('powershell', [
    '-NoProfile',
    '-Command',
    `$f=[IO.File]::Open('${locked}','Open','Read','None');'held';Start-Sleep 60`,
  ]);
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  const whileLocked = run(v2, dir);
  holder.kill();
  await new Promise((resolve) => holder.once('close', resolve));
  check(
    'a locked file fails the update and keeps the old version whole',
    whileLocked !== 0 &&
      JSON.parse(fs.readFileSync(at('runtime/runtime-manifest.json'))).version === '1.0.0' &&
      has('runtime/apps/server/dist/kator.js'),
    `exit ${whileLocked}`,
  );

  const updated = run(v2, dir);
  check('update succeeds', updated === 0 && has('runtime/only-in-2.0.0.js'), `exit ${updated}`);
  check(
    'the replaced version is kept to go back to',
    has('kator-previous/runtime/only-in-1.0.0.js') &&
      has('kator-previous/kator-desktop.exe') &&
      has('kator-previous/uninstall.exe'),
  );
  const again = run(v2, dir);
  check('the same version can be installed again', again === 0, `exit ${again}`);
  check('files dropped by the new version are gone', !has('runtime/only-in-1.0.0.js'));
  check(
    'bundled and downloaded components survive',
    [node1, ffmpeg, node2].every((name) => has('kator-components', name, 'tool.txt')),
  );
  check('user data in the install folder survives the update', has('projects/mine.json'));
  check('an older version is refused', run(v1, dir) !== 0 && has('runtime/only-in-2.0.0.js'));

  const lockedTool = spawn('powershell', [
    '-NoProfile',
    '-Command',
    `$f=[IO.File]::Open('${at('kator-components', ffmpeg, 'tool.txt')}','Open','Read','None');'held';Start-Sleep 60`,
  ]);
  await new Promise((resolve) => lockedTool.stdout.once('data', resolve));
  const toolLocked = run(v3, dir);
  lockedTool.kill();
  await new Promise((resolve) => lockedTool.once('close', resolve));
  check(
    'a locked tool fails a full upgrade and keeps the old version whole',
    toolLocked !== 0 &&
      has('runtime/only-in-2.0.0.js') &&
      has('kator-components', node2) &&
      !has('kator-components-new'),
    `exit ${toolLocked}`,
  );
  check(
    'a full upgrade replaces the app and drops older components',
    run(v3, dir) === 0 &&
      has('runtime/only-in-3.0.0.js') &&
      fs.readdirSync(at('kator-components')).sort().join() === [ffmpeg, node3].join() &&
      !has('kator-previous') &&
      has('projects/mine.json'),
  );
  const damaged = path.join(work, 'full-3.0.0/archives', `${node3}.pack.zst`);
  const bytes = fs.readFileSync(damaged);
  bytes[bytes.length >> 1] ^= 0xff;
  fs.writeFileSync(damaged, bytes);
  const broken = await bundle('4.0.0', 'full', [node3, ffmpeg], path.dirname(damaged));
  check(
    'a damaged tool stops a full upgrade and keeps the old version whole',
    run(broken, dir) !== 0 &&
      has('runtime/only-in-3.0.0.js') &&
      has('kator-components', node3, 'tool.txt') &&
      !has('kator-components-new'),
  );
  fs.symlinkSync(path.join(work, 'outside'), at('kator-components/link'), 'junction');

  write(at('kator-previous/runtime/old.js'), 'old');
  write(at('kator-discarded/runtime/new.js'), 'new');
  await uninstall(dir);
  const left = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  check('uninstall removes every Kator file', left.join() === 'projects', `left: ${left.join()}`);
  check('user data survives the uninstall', has('projects/mine.json'));
  check('linked folders are not followed', fs.existsSync(path.join(work, 'outside/original.mp4')));

  const clean = path.join(work, 'clean');
  check(
    'update installer is refused on a PC without Kator',
    run(v2, clean) !== 0 && !fs.existsSync(path.join(clean, 'kator-desktop.exe')),
  );
} finally {
  if (registered()) await uninstall(path.join(work, 'install'));
  spawnSync('reg', ['delete', UNINSTALL_KEY, '/f'], { stdio: 'ignore' });
  spawnSync('reg', ['delete', PRODUCT_KEY, '/f'], { stdio: 'ignore' });
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
