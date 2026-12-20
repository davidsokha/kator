// Builds every file of a Windows release into build/release/<version>. It uploads nothing.
//   pnpm desktop:release --first-release
//   pnpm desktop:release --previous <latest.json path or https URL> [--notes-file <file>]
// Signing reads TAURI_SIGNING_PRIVATE_KEY (or _PATH) and TAURI_SIGNING_PRIVATE_KEY_PASSWORD, and
// must match update-key.pub. For a test key, pass --public-key <file>.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARCHIVE_SUFFIX,
  RELEASES_URL,
  assertReleasable,
  compareVersions,
  componentInputs,
  downloadFile,
  packTools,
  reusePublishedComponents,
  updateFeed,
  updateInstallerHooks,
  updateSize,
  verifyUpdateSignature,
} from './release-files.mjs';
import { RUNTIME_COMPONENTS } from './runtime-components.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = path.join(repoRoot, 'apps/desktop/src-tauri');
const desktopDir = path.join(repoRoot, 'build/desktop');
const archiveDir = path.join(repoRoot, 'build/tool-archives');
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const git = (...gitArgs) =>
  execFileSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8' }).trim();

const { version } = JSON.parse(fs.readFileSync(path.join(tauriDir, 'tauri.conf.json'), 'utf8'));
const previousSource = option('--previous');
if (Boolean(previousSource) === args.includes('--first-release')) {
  throw new Error('Pass --previous <latest.json>, or --first-release when none was published');
}
if (!process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
  throw new Error('Set TAURI_SIGNING_PRIVATE_KEY or TAURI_SIGNING_PRIVATE_KEY_PATH to sign');
}
if (!args.includes('--allow-dirty') && git('status', '--porcelain', '--untracked-files=no')) {
  throw new Error('Commit or undo local changes first, so the release matches a commit');
}

// Only the signer sees the key; builds run third-party code.
const buildEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('TAURI_SIGNING_')),
);
function tauri(...tauriArgs) {
  const cli = path.join(repoRoot, 'node_modules/@tauri-apps/cli/tauri.js');
  const result = spawnSync(process.execPath, [cli, ...tauriArgs], {
    cwd: repoRoot,
    env: tauriArgs[0] === 'signer' ? process.env : buildEnv,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (result.status !== 0) throw new Error(`tauri ${tauriArgs[0]} failed`);
}

const previous = previousSource
  ? JSON.parse(
      previousSource.startsWith('https:')
        ? (await downloadFile(previousSource)).toString('utf8')
        : fs.readFileSync(previousSource, 'utf8'),
    )
  : null;
if (previous && compareVersions(version, previous.version) <= 0) {
  throw new Error(`${version} is not newer than the published ${previous.version}`);
}

const inputs = componentInputs(RUNTIME_TARGETS['win32-x64'], (file) =>
  git('rev-parse', `HEAD:${file}`),
);
const staged = JSON.parse(
  fs.readFileSync(path.join(desktopDir, 'runtime/runtime-manifest.json'), 'utf8'),
);
assertReleasable(staged);
if (staged.appVersion !== version) throw new Error('Run pnpm desktop:release:stage first');
const { manifest, reused } = await reusePublishedComponents({
  desktopDir,
  archiveDir,
  inputs,
  previous,
  download: downloadFile,
});

// The full installer carries these archives, and updates download the same files.
const toolsDir = path.join(desktopDir, 'kator-tools');
await packTools({ desktopDir, outDir: toolsDir, cacheDir: archiveDir });

const outDir = path.join(repoRoot, 'build/release', version);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const built = path.join(tauriDir, `target/release/bundle/nsis/Kator_${version}_x64-setup.exe`);
const installerConfig = path.join(tauriDir, 'tauri.installer.conf.json');

const setup = path.join(outDir, `Kator_${version}_x64-setup.exe`);
tauri('bundle', '--bundles', 'nsis', '--config', installerConfig, '--ci');
fs.copyFileSync(built, setup);

// Same app and shell, without the tools; the hooks check that those are already installed.
const hooks = path.join(repoRoot, 'build/release/update-hooks.nsh');
fs.writeFileSync(
  hooks,
  updateInstallerHooks(
    Object.values(manifest.components),
    path.join(tauriDir, 'nsis/update-hooks.nsh'),
  ),
);
const updateConfig = path.join(repoRoot, 'build/release/update.conf.json');
fs.writeFileSync(
  updateConfig,
  JSON.stringify({
    bundle: {
      windows: { allowDowngrades: false, nsis: { installerHooks: hooks, compression: 'lzma' } },
    },
  }),
);
const update = path.join(outDir, `Kator_${version}_x64-update.exe`);
tauri('bundle', '--bundles', 'nsis', '--config', installerConfig, '--config', updateConfig);
fs.copyFileSync(built, update);
fs.copyFileSync(setup, built);
tauri('signer', 'sign', '--app-version', version, update);
const signature = fs.readFileSync(`${update}.sig`, 'utf8').trim();
verifyUpdateSignature({
  data: fs.readFileSync(update),
  signature,
  publicKey: fs.readFileSync(
    option('--public-key') ?? path.join(tauriDir, 'update-key.pub'),
    'utf8',
  ),
  version,
});

const releaseUrl = option('--release-url') ?? `${RELEASES_URL}/v${version}`;
const components = {};
for (const { name, runtimePath } of RUNTIME_COMPONENTS) {
  if (reused[runtimePath]) {
    components[runtimePath] = reused[runtimePath];
    continue;
  }
  const folder = manifest.components[runtimePath];
  const file = `${folder}${ARCHIVE_SUFFIX}`;
  const archive = fs.readFileSync(path.join(toolsDir, file));
  fs.writeFileSync(path.join(outDir, file), archive);
  components[runtimePath] = {
    folder,
    url: `${releaseUrl}/${file}`,
    size: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'),
    inputs: inputs[name],
  };
}
const notesFile = option('--notes-file');
const feed = updateFeed({
  version,
  notes: notesFile ? fs.readFileSync(notesFile, 'utf8').trim() : '',
  date: new Date().toISOString(),
  url: `${releaseUrl}/${path.basename(update)}`,
  signature,
  size: fs.statSync(update).size,
  components,
});
fs.writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(feed, null, 2)}\n`);

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
console.log(
  `\nRelease files for ${version} (commit ${git('rev-parse', '--short', 'HEAD')}): ${outDir}`,
);
for (const file of fs.readdirSync(outDir)) {
  console.log(`  ${mb(fs.statSync(path.join(outDir, file)).size).padStart(9)}  ${file}`);
}
if (previous) {
  const size = updateSize(feed, previous);
  console.log(`Update from ${previous.version}: ${mb(size.bytes)}`);
  console.log(`  Changed tools: ${size.changed.join(', ') || 'none'}`);
}
