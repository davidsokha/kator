import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { GIT_RUNTIME_PATHS, sha256File } from './runtime-cache.mjs';
import { COMPONENTS_DIR, RUNTIME_COMPONENTS, componentDigest } from './runtime-components.mjs';

/**
 * Release files for split updates (docs/split-update-design.md).
 *
 * A component archive is one zstd stream holding a magic string, a length-prefixed JSON list of
 * files, then their bytes in order. It has no links, permissions or timestamps, so unpacking only
 * has to check names, sizes and hashes.
 */
const MAGIC = Buffer.from('KATORPK1');
const WINDOW_LOG = 27;
const MAX_FILES = 2_000;
const MAX_UNPACKED_BYTES = 1024 ** 3;
const SAFE_FILE = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9 ._+@()-]+(?:\/[A-Za-z0-9 ._+@()-]+)*$/;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function packComponent(directory, archivePath) {
  const names = fs
    .readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .sort();
  const bodies = names.map((name) => fs.readFileSync(path.join(directory, name)));
  const files = names.map((name, index) => {
    if (!SAFE_FILE.test(name)) throw new Error(`Unsupported file name in a component: ${name}`);
    return { path: name, size: bodies[index].length, sha256: sha256(bodies[index]) };
  });
  const header = Buffer.from(JSON.stringify(files));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  const archive = zlib.zstdCompressSync(Buffer.concat([MAGIC, length, header, ...bodies]), {
    params: {
      [zlib.constants.ZSTD_c_compressionLevel]: 19,
      [zlib.constants.ZSTD_c_windowLog]: WINDOW_LOG,
      [zlib.constants.ZSTD_c_checksumFlag]: 1,
    },
  });
  fs.writeFileSync(archivePath, archive);
  return { size: archive.length, sha256: sha256(archive) };
}

/** Unpacks into a new directory, which appears only once every file is verified. */
export function unpackComponent(archive, directory) {
  const data = zlib.zstdDecompressSync(archive, {
    params: { [zlib.constants.ZSTD_d_windowLogMax]: WINDOW_LOG },
    maxOutputLength: MAX_UNPACKED_BYTES,
  });
  if (!data.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a Kator component');
  let offset = MAGIC.length + 4 + data.readUInt32LE(MAGIC.length);
  const files = JSON.parse(data.subarray(MAGIC.length + 4, offset).toString('utf8'));
  if (!Array.isArray(files) || files.length > MAX_FILES) throw new Error('Invalid file list');
  const staging = `${directory}.partial`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    for (const file of files) {
      if (!SAFE_FILE.test(file.path)) throw new Error(`Unsafe path in archive: ${file.path}`);
      const body = data.subarray(offset, offset + file.size);
      if (!Number.isSafeInteger(file.size) || file.size < 0 || sha256(body) !== file.sha256) {
        throw new Error(`Damaged file in archive: ${file.path}`);
      }
      offset += file.size;
      const destination = path.join(staging, file.path);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, body, { flag: 'wx' });
    }
    if (offset !== data.length) throw new Error('Unexpected data after the last file');
    fs.renameSync(staging, directory);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** Raise a component's number when packaging changes its files without changing the inputs below. */
const COMPONENT_REVISIONS = {
  node: 1,
  git: 1,
  ffmpeg: 1,
  'workers-onnx': 1,
  'workers-voxpocket': 1,
  'workers-whisper': 1,
};

/**
 * Identifies what each component is built from. Native builds are not byte-for-byte repeatable, so
 * equal inputs mean the published archive is reused instead of the new build. `gitObject` returns
 * the committed object ID of a path.
 */
export function componentInputs(pins, gitObject) {
  const builders = ['scripts/native-build.mjs'].map(gitObject);
  const crates = [pins.ocrWorker, pins.speechWorker, pins.separationWorker];
  const inputs = {
    node: [pins.node],
    git: [pins.git, GIT_RUNTIME_PATHS],
    ffmpeg: [pins.ffmpeg],
    'workers-onnx': [
      pins.onnxruntime,
      pins.sherpaOnnx,
      crates,
      crates.map((crate) => gitObject(crate.crateDir)),
    ],
    'workers-voxpocket': [
      pins.voxpocketRuntime,
      pins.whisperRuntime.vulkanBuildTools,
      gitObject('scripts/build-voxpocket-runtime.mjs'),
      builders,
    ],
    'workers-whisper': [
      pins.whisperRuntime,
      gitObject('scripts/build-whisper-runtime.mjs'),
      builders,
    ],
  };
  return Object.fromEntries(
    Object.entries(inputs).map(([name, value]) => [
      name,
      sha256(JSON.stringify([COMPONENT_REVISIONS[name], value])),
    ]),
  );
}

/** Refuses to release a runtime that lacks a feature or carries the optional CUDA worker. */
export function assertReleasable(manifest) {
  for (const part of [
    'ocrWorker',
    'separationWorker',
    'speechWorker',
    'voxpocketRuntime',
    'whisperRuntime',
    'windowsProviderSandbox',
  ]) {
    if (!manifest[part]) throw new Error(`The runtime is missing ${part}`);
  }
  for (const part of ['voxpocketRuntime', 'whisperRuntime']) {
    const variants = [...(manifest[part].variants ?? [])].sort().join('+');
    if (variants !== 'cpu+vulkan') throw new Error(`${part} must be cpu+vulkan, not ${variants}`);
  }
  for (const { name, runtimePath } of RUNTIME_COMPONENTS) {
    if (!manifest.components?.[runtimePath]) throw new Error(`The runtime is missing ${name}`);
  }
}

/**
 * Replaces each rebuilt component with the published one when its inputs are unchanged. `download`
 * returns the bytes for a URL. Returns the previous feed entries that stay valid.
 */
export async function reusePublishedComponents({ desktopDir, inputs, previous, download }) {
  const manifestPath = path.join(desktopDir, 'runtime', 'runtime-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const root = path.join(desktopDir, COMPONENTS_DIR);
  const reused = {};
  for (const { name, runtimePath } of RUNTIME_COMPONENTS) {
    const published = previous?.components?.[runtimePath];
    const built = manifest.components[runtimePath];
    if (!published || (published.folder !== built && published.inputs !== inputs[name])) continue;
    if (published.folder !== built) {
      const archive = await download(published.url);
      if (archive.length !== published.size || sha256(archive) !== published.sha256) {
        throw new Error(`The published ${name} archive does not match the previous feed`);
      }
      const directory = path.join(root, published.folder);
      unpackComponent(archive, directory);
      if (published.folder !== `${name}-${componentDigest(directory)}`) {
        throw new Error(`The published ${name} archive does not match its folder name`);
      }
      const list = (folder) =>
        fs.readdirSync(path.join(root, folder), { recursive: true }).sort().join('\n');
      if (list(built) !== list(published.folder)) {
        throw new Error(
          `${name} has different files but the same inputs. Raise its number in COMPONENT_REVISIONS.`,
        );
      }
      fs.rmSync(path.join(root, built), { recursive: true });
      manifest.components[runtimePath] = published.folder;
      replaceDigests(manifest, runtimePath, path.join(root, published.folder));
    }
    reused[runtimePath] = { ...published, inputs: inputs[name] };
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifest, reused };
}

/** Updates the per-file digests in the manifest after a component was swapped. */
function replaceDigests(manifest, runtimePath, directory) {
  const inComponent = (file) =>
    typeof file === 'string' &&
    RUNTIME_COMPONENTS.find(
      (component) => file === component.runtimePath || file.startsWith(`${component.runtimePath}/`),
    )?.runtimePath === runtimePath;
  const digest = (file) => sha256File(path.join(directory, file.slice(runtimePath.length + 1)));
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (inComponent(value.binaryRelativePath)) {
      value.binarySha256 = digest(value.binaryRelativePath);
    }
    for (const [key, child] of Object.entries(value)) {
      if (inComponent(key) && typeof child === 'string' && key.includes('/', runtimePath.length)) {
        value[key] = digest(key);
      } else visit(child);
    }
  };
  for (const [key, value] of Object.entries(manifest)) if (key !== 'components') visit(value);
}

/** Installer hook source that stops the update installer when a tool it needs is missing. */
export function updateInstallerHooks(folders, updateHooksPath) {
  const checks = folders.map(
    (folder) =>
      `  \${IfNot} \${FileExists} "\${KATOR_COMPONENTS}\\${folder}\\*.*"\n` +
      `    !insertmacro KATOR_FAIL "This update needs a Kator tool that is not installed. Update from inside Kator, or use the full installer."\n` +
      `  \${EndIf}\n`,
  );
  return `!macro KATOR_REQUIRE_COMPONENTS\n${checks.join('')}!macroend\n!include "${updateHooksPath}"\n`;
}

/** Tauri's static feed plus the components the new version needs. */
export function updateFeed({ version, notes, date, url, signature, size, components }) {
  return {
    version,
    notes,
    pub_date: date,
    platforms: { 'windows-x86_64': { signature, url } },
    installerSize: size,
    components,
  };
}

/** Download size for someone updating from the previous release. */
export function updateSize(feed, previous) {
  const have = new Set(Object.values(previous?.components ?? {}).map((entry) => entry.folder));
  const changed = Object.values(feed.components).filter((entry) => !have.has(entry.folder));
  return {
    changed: changed.map((entry) => entry.folder),
    bytes: feed.installerSize + changed.reduce((total, entry) => total + entry.size, 0),
  };
}
