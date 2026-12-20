import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sha256File } from './runtime-cache.mjs';

/**
 * Third-party tools the installer keeps outside `runtime/`, in `kator-components/<name>-<digest>/`,
 * so an app update does not replace them (docs/split-update-design.md). The manifest maps each
 * runtime path to its folder. `apps/server/src/runtime-tools.ts` and the desktop supervisor read
 * the same map. More specific paths come first.
 */
export const COMPONENTS_DIR = 'kator-components';
export const RUNTIME_COMPONENTS = [
  { name: 'workers-voxpocket', runtimePath: 'workers/voxpocket' },
  { name: 'workers-whisper', runtimePath: 'workers/whisper' },
  { name: 'workers-onnx', runtimePath: 'workers' },
  { name: 'ffmpeg', runtimePath: 'ffmpeg' },
  { name: 'git', runtimePath: 'git' },
  { name: 'node', runtimePath: 'node' },
];
const COMPONENT_FOLDER = /^[a-z0-9-]+-[0-9a-f]{64}$/;

function listFiles(root, directory = root) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return listFiles(root, full);
    if (!entry.isFile()) throw new Error(`A component may only contain regular files: ${full}`);
    return [path.relative(root, full).split(path.sep).join('/')];
  });
}

/** Identifies a component by its file names and contents, independent of timestamps and archives. */
export function componentDigest(directory) {
  const hash = createHash('sha256');
  for (const file of listFiles(directory).sort()) {
    hash.update(`${sha256File(path.join(directory, file))}  ${file}\n`);
  }
  return hash.digest('hex');
}

/** The real location of a runtime path such as `ffmpeg/bin/ffmpeg.exe`. */
export function resolveRuntimePath(runtimeRoot, manifest, relativePath) {
  const requested = relativePath.split(/[\\/]/).join('/');
  const match = Object.keys(manifest.components ?? {})
    .filter((prefix) => requested === prefix || requested.startsWith(`${prefix}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (!match) return path.join(runtimeRoot, requested);
  const folder = manifest.components[match];
  if (!COMPONENT_FOLDER.test(folder)) throw new Error(`Invalid component folder: ${folder}`);
  const root = path.join(path.dirname(runtimeRoot), COMPONENTS_DIR, folder);
  return path.join(root, requested.slice(match.length));
}

/** Copies a staged single-folder runtime into `outDir/runtime` and `outDir/kator-components`. */
export function splitRuntime(sourceRoot, outDir) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(sourceRoot, 'runtime-manifest.json'), 'utf8'),
  );
  if (manifest.components) throw new Error(`${sourceRoot} is already split`);
  const runtimeRoot = path.join(outDir, 'runtime');
  fs.cpSync(sourceRoot, runtimeRoot, { recursive: true });
  const components = {};
  for (const { name, runtimePath } of RUNTIME_COMPONENTS) {
    const staged = path.join(runtimeRoot, ...runtimePath.split('/'));
    if (!fs.existsSync(staged)) continue;
    const folder = `${name}-${componentDigest(staged)}`;
    fs.mkdirSync(path.join(outDir, COMPONENTS_DIR), { recursive: true });
    fs.renameSync(staged, path.join(outDir, COMPONENTS_DIR, folder));
    components[runtimePath] = folder;
  }
  fs.writeFileSync(
    path.join(runtimeRoot, 'runtime-manifest.json'),
    `${JSON.stringify({ ...manifest, components }, null, 2)}\n`,
  );
  return components;
}
