import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function argValue(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

function requireFile(filePath, hint) {
  if (!fs.existsSync(filePath)) throw new Error(`${hint}: ${filePath}`);
}

function copyInto(source, destination) {
  if (!fs.existsSync(source)) throw new Error(`Missing build input: ${source}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

const workspaceVersions = Object.fromEntries(
  ['contracts', 'kator-core'].map((directory) => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'packages', directory, 'package.json'), 'utf8'),
    );
    return [manifest.name, manifest.version];
  }),
);

function copyRuntimePackageJson(source, destination) {
  const manifest = JSON.parse(fs.readFileSync(source, 'utf8'));
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    if (!manifest[field]) continue;
    for (const [name, version] of Object.entries(manifest[field])) {
      if (typeof version === 'string' && version.startsWith('workspace:')) {
        manifest[field][name] = workspaceVersions[name] ?? manifest.version;
      }
    }
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, `${JSON.stringify(manifest, null, 2)}\n`);
}

const target = argValue(
  '--target',
  process.env['KATOR_RUNTIME_TARGET'] ?? `${process.platform}-${process.arch}`,
);
const outDir = path.resolve(argValue('--out', path.join(repoRoot, 'build', 'runtime')));
const allowMissingTools = args.includes('--allow-missing-tools');
const ffmpegDirArg = argValue('--ffmpeg-dir', '');
const pins = RUNTIME_TARGETS[target];

if (
  outDir === path.parse(outDir).root ||
  outDir === repoRoot ||
  repoRoot.startsWith(`${outDir}${path.sep}`)
) {
  throw new Error(`Refusing to package into ${outDir}`);
}

requireFile(
  path.join(repoRoot, 'apps', 'web', 'dist', 'index.html'),
  'Build the web workspace first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'apps', 'server', 'dist', 'kator.js'),
  'Build the server workspace first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'packages', 'contracts', 'dist', 'index.js'),
  'Build @kator/contracts first with "pnpm build"',
);
requireFile(
  path.join(repoRoot, 'packages', 'kator-core', 'dist', 'index.js'),
  'Build @kator/core first with "pnpm build"',
);

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// Mirror the workspace layout so the server's relative asset, font and web-root lookups work
// unchanged without pnpm symlinks, Vite or the source tree.
copyInto(
  path.join(repoRoot, 'apps', 'server', 'dist'),
  path.join(outDir, 'apps', 'server', 'dist'),
);
copyInto(
  path.join(repoRoot, 'apps', 'server', 'assets'),
  path.join(outDir, 'apps', 'server', 'assets'),
);
copyRuntimePackageJson(
  path.join(repoRoot, 'apps', 'server', 'package.json'),
  path.join(outDir, 'apps', 'server', 'package.json'),
);
copyInto(path.join(repoRoot, 'apps', 'web', 'dist'), path.join(outDir, 'apps', 'web', 'dist'));
for (const workspacePackage of ['contracts', 'kator-core']) {
  const packageName = workspacePackage === 'contracts' ? '@kator/contracts' : '@kator/core';
  const packageDir = path.join(repoRoot, 'packages', workspacePackage);
  const stagedPackage = path.join(outDir, 'packages', workspacePackage);
  copyInto(path.join(packageDir, 'dist'), path.join(stagedPackage, 'dist'));
  copyRuntimePackageJson(
    path.join(packageDir, 'package.json'),
    path.join(stagedPackage, 'package.json'),
  );
  const modulePackage = path.join(outDir, 'node_modules', packageName);
  copyInto(path.join(packageDir, 'dist'), path.join(modulePackage, 'dist'));
  copyRuntimePackageJson(
    path.join(packageDir, 'package.json'),
    path.join(modulePackage, 'package.json'),
  );
}
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  copyInto(path.join(repoRoot, file), path.join(outDir, file));
}

const cacheRoot = path.join(repoRoot, 'build', 'runtime-deps', target);
const bundledTools = { node: null, git: null, ffmpeg: null };

if (pins && !allowMissingTools) {
  const nodeCached = fs.existsSync(path.join(cacheRoot, 'node', 'node.exe'));
  const gitCached = fs.existsSync(path.join(cacheRoot, 'git', 'cmd', 'git.exe'));
  if (!nodeCached || !gitCached) {
    const prepared = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'prepare-runtime-tools.mjs'), '--target', target],
      { stdio: 'inherit' },
    );
    if (prepared.status !== 0) {
      throw new Error(
        `Could not prepare pinned runtime tools for ${target}; pass --allow-missing-tools for a JS-only staging check.`,
      );
    }
  }
}
const nodeCache = path.join(cacheRoot, 'node');
const gitCache = path.join(cacheRoot, 'git');
const hasNode = fs.existsSync(path.join(nodeCache, 'node.exe'));
const hasGit = fs.existsSync(path.join(gitCache, 'cmd', 'git.exe'));
if (pins && (!hasNode || !hasGit) && allowMissingTools) {
  console.warn('Warning: packaging without all pinned runtime tools (--allow-missing-tools).');
}
if (hasNode) {
  fs.cpSync(nodeCache, path.join(outDir, 'node'), { recursive: true });
  bundledTools.node = pins?.node.version ?? 'bundled';
}
if (hasGit) {
  fs.cpSync(gitCache, path.join(outDir, 'git'), { recursive: true });
  bundledTools.git = pins?.git.version ?? 'bundled';
}

const ffmpegSource = ffmpegDirArg
  ? path.resolve(ffmpegDirArg)
  : fs.existsSync(path.join(cacheRoot, 'ffmpeg', 'bin'))
    ? path.join(cacheRoot, 'ffmpeg')
    : null;
if (ffmpegSource) {
  const ffmpegExe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const ffprobeExe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  requireFile(path.join(ffmpegSource, 'bin', ffmpegExe), 'FFmpeg bin/ffmpeg is required');
  requireFile(path.join(ffmpegSource, 'bin', ffprobeExe), 'FFmpeg bin/ffprobe is required');
  fs.cpSync(ffmpegSource, path.join(outDir, 'ffmpeg'), { recursive: true });
  bundledTools.ffmpeg = 'provided';
}

const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const manifest = {
  schemaVersion: 1,
  product: 'Kator',
  version: packageJson.version,
  target,
  serverEntry: 'apps/server/dist/kator.js',
  webRoot: 'apps/web/dist',
  workspacePackages: ['@kator/contracts', '@kator/core'],
  bundledTools,
};
fs.writeFileSync(
  path.join(outDir, 'runtime-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

console.log(`Packaged Kator runtime ${target} at ${outDir}`);
console.log(
  `Bundled tools: node=${String(bundledTools.node)}, git=${String(bundledTools.git)}, ffmpeg=${String(bundledTools.ffmpeg)}`,
);
