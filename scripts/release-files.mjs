import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { GIT_RUNTIME_PATHS, sha256File } from './runtime-cache.mjs';
import { COMPONENTS_DIR, RUNTIME_COMPONENTS, componentDigest } from './runtime-components.mjs';

export const RELEASES_URL = 'https://github.com/davidsokha/kator/releases/download';

/**
 * Release files for split updates (docs/split-update-design.md).
 *
 * A component archive is one zstd stream holding a magic string, a length-prefixed JSON list of
 * files, then their bytes in order. It has no links, permissions or timestamps, so unpacking only
 * has to check names, sizes and hashes.
 */
export const ARCHIVE_SUFFIX = '.pack.zst';
const MAGIC = Buffer.from('KATORPK1');
const WINDOW_LOG = 27;
const MAX_FILES = 2_000;
const MAX_UNPACKED_BYTES = 1024 ** 3;
const SAFE_FILE = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9 ._+@()-]+(?:\/[A-Za-z0-9 ._+@()-]+)*$/;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const zstdCompress = promisify(zlib.zstdCompress);

export async function packComponent(directory, archivePath) {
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
  const archive = await zstdCompress(Buffer.concat([MAGIC, length, header, ...bodies]), {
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

/**
 * Writes one archive per tool of `desktopDir` into `outDir`. An archive in `cacheDir` is used again
 * when it unpacks to exactly the folder's contents, because strong compression is slow.
 */
export async function packTools({ desktopDir, outDir, cacheDir }) {
  const root = path.join(desktopDir, COMPONENTS_DIR);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const pack = async (folder) => {
    const cached = path.join(cacheDir, `${folder}${ARCHIVE_SUFFIX}`);
    const reused = archiveMatches(cached, folder);
    if (!reused) {
      const partial = `${cached}.partial`;
      await packComponent(path.join(root, folder), partial);
      fs.renameSync(partial, cached);
    }
    fs.copyFileSync(cached, path.join(outDir, path.basename(cached)));
    return [folder, reused];
  };
  return Object.fromEntries(await Promise.all(fs.readdirSync(root).map(pack)));
}

function archiveMatches(archive, folder) {
  if (!fs.existsSync(archive)) return false;
  const directory = `${archive}.check`;
  fs.rmSync(directory, { recursive: true, force: true });
  try {
    unpackComponent(fs.readFileSync(archive), directory);
    return folder.endsWith(`-${componentDigest(directory)}`);
  } catch {
    return false;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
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
  const crates = [pins.ocrWorker, pins.speechWorker, pins.separationWorker, pins.kramaWorker];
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
    'kramaWorker',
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
 * returns the bytes for a URL. Downloaded archives are kept in `archiveDir` for packing. Returns the previous feed entries that stay valid.
 */
export async function reusePublishedComponents({
  desktopDir,
  archiveDir,
  inputs,
  previous,
  download,
}) {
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
      fs.mkdirSync(archiveDir, { recursive: true });
      fs.writeFileSync(path.join(archiveDir, `${published.folder}${ARCHIVE_SUFFIX}`), archive);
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

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Orders two versions by SemVer precedence: negative, zero or positive. */
export function compareVersions(left, right) {
  const [a, b] = [left, right].map((version) => {
    const match = SEMVER.exec(version);
    if (!match) throw new Error(`Invalid version: ${version}`);
    return { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') };
  });
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] - b.core[index];
  }
  if (!a.pre || !b.pre) return Number(Boolean(b.pre)) - Number(Boolean(a.pre));
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const [x, y] = [a.pre[index], b.pre[index]];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const [xNumber, yNumber] = [x, y].map((part) => /^\d+$/.test(part));
    if (xNumber && yNumber) return Number(x) - Number(y);
    if (xNumber !== yNumber) return xNumber ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Checks an update installer the way the app will: a minisign signature from Kator's key, over both
 * the file and a comment that names the version. Both values are base64 text, as Tauri stores them.
 */
export function verifyUpdateSignature({ data, signature, publicKey, version }) {
  const line = (text, index) =>
    Buffer.from(text, 'base64').toString('utf8').split('\n')[index] ?? '';
  const key = Buffer.from(line(publicKey, 1), 'base64');
  const signed = Buffer.from(line(signature, 1), 'base64');
  if (key.length !== 42 || signed.length !== 74 || signed.toString('latin1', 0, 2) !== 'ED') {
    throw new Error('Unsupported update key or signature');
  }
  if (!key.subarray(2, 10).equals(signed.subarray(2, 10))) {
    throw new Error('The update was signed with a different key');
  }
  const ed25519 = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), key.subarray(10)]),
    format: 'der',
    type: 'spki',
  });
  const comment = line(signature, 2)
    .trimEnd()
    .replace(/^trusted comment: /, '');
  const global = Buffer.concat([signed.subarray(10), Buffer.from(comment)]);
  if (
    !verify(null, createHash('blake2b512').update(data).digest(), ed25519, signed.subarray(10)) ||
    !verify(null, global, ed25519, Buffer.from(line(signature, 3), 'base64'))
  ) {
    throw new Error('The update signature is not valid');
  }
  if (!comment.split('\t').includes(`version:${version}`)) {
    throw new Error(`The update signature is not for version ${version}`);
  }
}

/** Downloads everything a feed points to and checks it, before any installed app can see the feed. */
export async function verifyPublishedFeed({ feed, version, current, publicKey, download }) {
  if (feed.version !== version) throw new Error(`The feed is for ${feed.version}, not ${version}`);
  if (current && compareVersions(version, current.version) < 0) {
    throw new Error(`${version} is older than ${current.version}, which this channel offers now`);
  }
  const { url, signature } = feed.platforms['windows-x86_64'];
  const entries = RUNTIME_COMPONENTS.map(({ name, runtimePath }) => {
    const entry = feed.components?.[runtimePath];
    if (!entry) throw new Error(`The feed is missing ${name}`);
    return { name, ...entry };
  });
  for (const link of [url, ...entries.map((entry) => entry.url)]) {
    if (!link.startsWith(`${RELEASES_URL}/`)) throw new Error(`Unexpected download: ${link}`);
  }
  const data = await download(url);
  if (data.length !== feed.installerSize) throw new Error('The update installer has a wrong size');
  verifyUpdateSignature({ data, signature, publicKey, version });
  for (const { name, url: link, size, sha256: expected } of entries) {
    const archive = await download(link);
    if (archive.length !== size || sha256(archive) !== expected) {
      throw new Error(`The published ${name} archive does not match the feed`);
    }
  }
}

export async function downloadFile(url) {
  if (new URL(url).protocol !== 'https:') throw new Error(`Refusing to download from ${url}`);
  const response = await fetch(url, { signal: AbortSignal.timeout(600_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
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
