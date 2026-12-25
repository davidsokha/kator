import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';
import {
  copyGitRuntime,
  findPreparedVoxpocket,
  GIT_RUNTIME_PATHS,
  findPreparedWhisper,
  sha256File,
  TOOL_METADATA_FILE,
  toolCacheDirectory,
  verifyPreparedTool,
  voxpocketBuildInputs,
  voxpocketCacheDirectory,
  withoutCudaVariant,
  writeToolMetadata,
  writeVoxpocketMetadata,
  whisperBuildInputs,
  whisperCacheDirectory,
  writeWhisperMetadata,
} from './runtime-cache.mjs';
import { CUDA_RUNTIME_DLLS, findCudaToolkit } from './native-build.mjs';
import {
  RELEASES_URL,
  compareVersions,
  componentInputs,
  packComponent,
  packTools,
  reusePublishedComponents,
  unpackComponent,
  updateFeed,
  updateSize,
  verifyPublishedFeed,
  verifyUpdateSignature,
} from './release-files.mjs';
import { reuseRustProgram } from './rust-programs.mjs';
import { chooseArtifact, isTrustedRun } from './release-cache.mjs';
import {
  RUNTIME_COMPONENTS,
  componentDigest,
  resolveRuntimePath,
  splitRuntime,
} from './runtime-components.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const packageScript = path.join(scriptsDir, 'package-runtime.mjs');

function scratch(t) {
  const directory = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), 'kator-packaging-test-')),
  );
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

test('the installer layout moves tools into content-named folders and keeps them when only the app changes', (t) => {
  const root = scratch(t);
  const stage = (name, files) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name, file)), { recursive: true });
      fs.writeFileSync(path.join(root, name, file), text);
    }
    const out = path.join(root, `${name}-split`);
    return { out, components: splitRuntime(path.join(root, name), out) };
  };
  const files = {
    'runtime-manifest.json': '{"product":"Kator"}',
    'apps/server/dist/kator.js': 'v1',
    'node/node.exe': 'node',
    'ffmpeg/bin/ffmpeg.exe': 'ffmpeg',
    'workers/kator-speech-worker.exe': 'speech',
    'workers/whisper/cpu/whisper-cli.exe': 'whisper',
  };
  const first = stage('first', files);
  assert.deepEqual(Object.keys(first.components).sort(), [
    'ffmpeg',
    'node',
    'workers',
    'workers/whisper',
  ]);
  const runtimeRoot = path.join(first.out, 'runtime');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(runtimeRoot, 'runtime-manifest.json'), 'utf8'),
  );
  assert.equal(manifest.product, 'Kator');
  for (const [file, text] of Object.entries(files).slice(1)) {
    const resolved = resolveRuntimePath(runtimeRoot, manifest, file);
    assert.equal(fs.readFileSync(resolved, 'utf8'), text, file);
    assert.equal(resolved.startsWith(runtimeRoot + path.sep), file.startsWith('apps/'), file);
  }
  assert.equal(fs.existsSync(path.join(root, 'first', 'node', 'node.exe')), true);

  const launcher = fs.readFileSync(path.join(runtimeRoot, 'bin', 'kator.cmd'), 'utf8');
  assert.match(launcher, new RegExp(`kator-components\\\\${first.components.node}\\\\node\\.exe`));
  const { identifier } = JSON.parse(
    fs.readFileSync(new URL('../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
  );
  assert.ok(launcher.includes(`%LOCALAPPDATA%\\${identifier}"`), 'the state folder of the app');

  const appOnly = stage('second', { ...files, 'apps/server/dist/kator.js': 'v2' });
  assert.deepEqual(appOnly.components, first.components);
  const newTool = stage('third', { ...files, 'ffmpeg/bin/ffmpeg.exe': 'newer' });
  assert.notEqual(newTool.components.ffmpeg, first.components.ffmpeg);
  assert.equal(newTool.components.node, first.components.node);

  assert.throws(() => resolveRuntimePath(root, { components: { node: '../evil' } }, 'node/x'));
});

test('component archives restore the same files and reject damaged or unsafe content', async (t) => {
  const root = scratch(t);
  const source = path.join(root, 'tool');
  fs.mkdirSync(path.join(source, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(source, 'bin', 'tool.exe'), 'program');
  fs.writeFileSync(path.join(source, 'LICENSE'), '');
  const packed = await packComponent(source, path.join(root, 'tool.pack.zst'));
  const archive = fs.readFileSync(path.join(root, 'tool.pack.zst'));
  assert.deepEqual(packed, {
    size: archive.length,
    sha256: sha256File(path.join(root, 'tool.pack.zst')),
  });
  unpackComponent(archive, path.join(root, 'copy'));
  assert.equal(componentDigest(path.join(root, 'copy')), componentDigest(source));

  const damaged = Buffer.from(archive);
  damaged[damaged.length - 6] ^= 1;
  assert.throws(() => unpackComponent(damaged, path.join(root, 'damaged')));

  const forge = (name, body = 'x', hash = createHash('sha256').update('x').digest('hex')) => {
    const header = Buffer.from(JSON.stringify([{ path: name, size: 1, sha256: hash }]));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length);
    return zstdCompressSync(
      Buffer.concat([Buffer.from('KATORPK1'), length, header, Buffer.from(body)]),
    );
  };
  for (const name of ['../evil', 'a/../../evil', '/evil', 'C:/evil', 'a\\evil', './evil', '']) {
    assert.throws(() => unpackComponent(forge(name), path.join(root, 'bad')), /Unsafe path/, name);
  }
  assert.throws(() => unpackComponent(forge('a', 'y'), path.join(root, 'bad')), /Damaged file/);
  assert.throws(() => unpackComponent(forge('a', 'xx'), path.join(root, 'bad')), /Unexpected data/);
  assert.equal(fs.existsSync(path.join(root, 'bad')), false);
  assert.equal(fs.existsSync(path.join(root, 'bad.partial')), false);
  assert.equal(fs.existsSync(path.join(root, 'evil')), false);
});

test('a release reuses published tools with unchanged inputs, so updates stay small', async (t) => {
  const root = scratch(t);
  const runtimeFiles = {
    'apps/server/dist/kator.js': 'app',
    'node/node.exe': 'node',
    'workers/kator-speech-worker.exe': 'build one',
  };
  const build = (name, files) => {
    const source = path.join(root, `${name}-source`);
    for (const [file, text] of Object.entries({ ...runtimeFiles, ...files })) {
      fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
      fs.writeFileSync(path.join(source, file), text);
    }
    const speechWorker = {
      binaryRelativePath: 'workers/kator-speech-worker.exe',
      binarySha256: sha256File(path.join(source, 'workers/kator-speech-worker.exe')),
    };
    fs.writeFileSync(path.join(source, 'runtime-manifest.json'), JSON.stringify({ speechWorker }));
    const desktopDir = path.join(root, name);
    return { desktopDir, components: splitRuntime(source, desktopDir) };
  };
  const inputs = { node: 'n1', 'workers-onnx': 'w1' };
  const names = { node: 'node', workers: 'workers-onnx' };
  const first = build('first', {});
  const archives = {};
  const components = {};
  for (const [runtimePath, folder] of Object.entries(first.components)) {
    const file = path.join(root, `${folder}.pack.zst`);
    const packed = await packComponent(
      path.join(first.desktopDir, 'kator-components', folder),
      file,
    );
    const url = `https://example.test/${folder}`;
    archives[url] = fs.readFileSync(file);
    components[runtimePath] = { folder, url, ...packed, inputs: inputs[names[runtimePath]] };
  }
  const feed = (version, entries) =>
    updateFeed({
      version,
      notes: '',
      date: '',
      url: '',
      signature: '',
      size: 5,
      components: entries,
    });
  const previous = feed('1.0.0', components);
  const download = async (url) => archives[url];
  const archiveDir = path.join(root, 'archives');

  // A rebuild with different bytes but the same inputs goes back to the published worker.
  const second = build('second', { 'workers/kator-speech-worker.exe': 'build two' });
  assert.notEqual(second.components.workers, first.components.workers);
  const kept = await reusePublishedComponents({
    ...second,
    archiveDir,
    inputs,
    previous,
    download,
  });
  assert.deepEqual(kept.manifest.components, first.components);
  const worker = resolveRuntimePath(
    path.join(second.desktopDir, 'runtime'),
    kept.manifest,
    'workers/kator-speech-worker.exe',
  );
  assert.equal(fs.readFileSync(worker, 'utf8'), 'build one');
  assert.equal(kept.manifest.speechWorker.binarySha256, sha256File(worker));
  assert.deepEqual(updateSize(feed('2.0.0', kept.reused), previous), { changed: [], bytes: 5 });

  // The full installer gets the published archives. A damaged copy in the cache is packed again.
  const pack = (outDir) =>
    packTools({ ...second, outDir: path.join(root, outDir), cacheDir: archiveDir });
  const { node, workers } = first.components;
  assert.deepEqual(await pack('tools'), { [node]: false, [workers]: true });
  const shipped = path.join(root, 'tools', `${workers}.pack.zst`);
  assert.deepEqual(fs.readFileSync(shipped), archives[components.workers.url]);
  fs.writeFileSync(path.join(archiveDir, `${node}.pack.zst`), 'damaged');
  assert.deepEqual(await pack('again'), { [node]: false, [workers]: true });
  assert.equal(sha256File(path.join(root, 'again', `${node}.pack.zst`)), components.node.sha256);

  // Changed inputs keep the new build, and only that tool is downloaded.
  const third = build('third', { 'workers/kator-speech-worker.exe': 'build three' });
  const changed = await reusePublishedComponents({
    ...third,
    archiveDir,
    inputs: { ...inputs, 'workers-onnx': 'w2' },
    previous,
    download,
  });
  assert.deepEqual(Object.keys(changed.reused), ['node']);
  const next = { ...changed.reused, workers: { folder: third.components.workers, size: 7 } };
  assert.deepEqual(updateSize(feed('3.0.0', next), previous), {
    changed: [third.components.workers],
    bytes: 12,
  });

  // A tampered archive or a changed file list stops the release.
  const tampered = build('tampered', { 'workers/kator-speech-worker.exe': 'build four' });
  await assert.rejects(
    reusePublishedComponents({
      ...tampered,
      archiveDir,
      inputs,
      previous,
      download: async () => Buffer.alloc(9),
    }),
    /does not match the previous feed/,
  );
  const extra = build('extra', { 'workers/new.dll': 'new' });
  await assert.rejects(
    reusePublishedComponents({ ...extra, archiveDir, inputs, previous, download }),
    /COMPONENT_REVISIONS/,
  );
});

test('a release reuses build results only from its own successful runs on main', () => {
  const run = {
    path: '.github/workflows/release-windows.yml',
    event: 'workflow_dispatch',
    head_branch: 'main',
    conclusion: 'success',
    head_repository: { full_name: 'owner/kator' },
  };
  assert.equal(isTrustedRun(run, 'owner/kator'), true);
  for (const change of [
    { path: '.github/workflows/ci.yml' },
    { event: 'pull_request' },
    { head_branch: 'feature' },
    { conclusion: 'failure' },
    { head_repository: { full_name: 'fork/kator' } },
    { head_repository: null },
  ]) {
    assert.equal(isTrustedRun({ ...run, ...change }, 'owner/kator'), false);
  }

  const artifact = (name, expired = false) => ({ name, expired });
  const [old, wanted] = [artifact('release-cache-old'), artifact('release-cache-new')];
  const files = artifact('release-files');
  assert.equal(chooseArtifact([files, old, wanted], wanted.name), wanted);
  assert.equal(chooseArtifact([files, old], wanted.name), old);
  assert.equal(chooseArtifact([files, artifact(wanted.name, true)], wanted.name), null);
});

test('a helper program is compiled again when its source, compiler or file changes', (t) => {
  const root = scratch(t);
  const crateDir = path.join(root, 'crate');
  const programsDir = path.join(root, 'programs');
  const built = path.join(crateDir, 'target/release/tool.exe');
  const source = path.join(crateDir, 'src/main.rs');
  for (const file of [built, source]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(source, 'one');
  let builds = 0;
  const pin = { toolchain: '1.0.0', binaryName: 'tool.exe' };
  const run = (changes = {}) =>
    reuseRustProgram({
      crateDir,
      pin: { ...pin, ...changes },
      programsDir,
      build: () => {
        builds += 1;
        fs.writeFileSync(built, `build ${builds}`);
        return built;
      },
    });

  assert.equal(run().reused, false);
  const kept = run();
  assert.equal(kept.reused, true);
  assert.equal(fs.readFileSync(kept.program, 'utf8'), 'build 1');

  fs.writeFileSync(source, 'two');
  assert.equal(run().reused, false);
  fs.writeFileSync(path.join(crateDir, 'src/added.rs'), '');
  assert.equal(run().reused, false);
  assert.equal(run({ toolchain: '1.0.1' }).reused, false);
  fs.writeFileSync(kept.program, 'damaged');
  assert.equal(run({ toolchain: '1.0.1' }).reused, false);
  assert.equal(run({ toolchain: '1.0.1' }).reused, true);
  assert.equal(builds, 5);
});

test('component inputs change only for the tool whose pin or source changed', () => {
  const pins = RUNTIME_TARGETS['win32-x64'];
  const base = componentInputs(pins, (file) => `object ${file}`);
  assert.equal(Object.keys(base).length, 6);
  const changed = (next) => Object.keys(base).filter((name) => next[name] !== base[name]);
  assert.deepEqual(
    changed(
      componentInputs({ ...pins, node: { ...pins.node, version: '9' } }, (f) => `object ${f}`),
    ),
    ['node'],
  );
  assert.deepEqual(
    changed(componentInputs(pins, (f) => (f.includes('kator-speech-rs') ? 'new' : `object ${f}`))),
    ['workers-onnx'],
  );
});

test('packaged Git keeps only the local-history files and fails when one is missing', (t) => {
  const root = scratch(t);
  const source = path.join(root, 'mingit');
  const extra = ['ucrt64/bin/git-credential-manager.exe', 'usr/bin/sh.exe'];
  for (const relativePath of [...GIT_RUNTIME_PATHS, ...extra]) {
    const isDirectory = relativePath.includes('/licenses/');
    const file = path.join(source, relativePath, ...(isDirectory ? ['COPYING'] : []));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, relativePath);
  }
  const staged = path.join(root, 'staged');
  copyGitRuntime(source, staged);
  for (const relativePath of GIT_RUNTIME_PATHS) {
    assert.ok(fs.existsSync(path.join(staged, relativePath)), relativePath);
  }
  for (const relativePath of extra) {
    assert.equal(fs.existsSync(path.join(staged, relativePath)), false, relativePath);
  }

  fs.rmSync(path.join(source, 'ucrt64/bin/libz-1.dll'));
  assert.throws(() => copyGitRuntime(source, path.join(root, 'incomplete')), /libz-1\.dll/);
});

test('prepared tool cache is keyed by version and checksum and verifies its binary digest', (t) => {
  const root = scratch(t);
  const target = 'win32-x64';
  const pin = RUNTIME_TARGETS[target].node;
  const cacheDir = toolCacheDirectory(root, 'node', pin);
  assert.ok(cacheDir.includes(pin.version));
  assert.ok(cacheDir.includes(pin.sha256));

  const changedVersion = { ...pin, version: '99.0.0' };
  const changedChecksum = { ...pin, sha256: 'f'.repeat(64) };
  assert.notEqual(toolCacheDirectory(root, 'node', changedVersion), cacheDir);
  assert.notEqual(toolCacheDirectory(root, 'node', changedChecksum), cacheDir);

  fs.mkdirSync(cacheDir, { recursive: true });
  const binaryPath = path.join(cacheDir, 'node.exe');
  fs.writeFileSync(binaryPath, 'verified node binary');
  writeToolMetadata(cacheDir, {
    target,
    tool: 'node',
    pin,
    binaryRelativePath: 'node.exe',
  });
  assert.equal(fs.existsSync(path.join(cacheDir, TOOL_METADATA_FILE)), true);
  const verified = verifyPreparedTool(cacheDir, { target, tool: 'node', pin });
  assert.equal(verified.ok, true);
  assert.equal(verified.metadata.binarySha256, sha256File(binaryPath));

  fs.writeFileSync(binaryPath, 'tampered node binary');
  const tampered = verifyPreparedTool(cacheDir, { target, tool: 'node', pin });
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason, /digest/);

  fs.writeFileSync(binaryPath, 'verified node binary');
  const changedPin = verifyPreparedTool(cacheDir, {
    target,
    tool: 'node',
    pin: changedChecksum,
  });
  assert.equal(changedPin.ok, false);
  assert.match(changedPin.reason, /runtime pin/);
});

test('prepared ONNX Runtime cache verifies its pinned library and runtime pin', (t) => {
  const root = scratch(t);
  const target = 'win32-x64';
  const pins = RUNTIME_TARGETS[target];
  assert.equal(pins.onnxruntime.version, '1.32.0');
  assert.match(pins.onnxruntime.sha256, /^[0-9a-f]{64}$/);
  assert.equal(pins.ocrWorker.version, '0.1.0');
  assert.equal(pins.ocrWorker.toolchain, '1.100.0');
  assert.equal(pins.speechWorker.version, '0.1.0');
  assert.equal(pins.speechWorker.toolchain, '1.100.0');
  assert.equal(pins.speechWorker.binaryName, 'kator-speech-worker.exe');
  assert.equal(pins.speechWorker.crateDir, 'tools/benchmarks/speech/kator-speech-rs');
  assert.equal(pins.voxpocketRuntime.version, '0.3.2-e5b8953');
  assert.equal(pins.voxpocketRuntime.upstreamCommit, 'e5b89534e379c79b923c9969b79c3858d140bedb');
  assert.equal(pins.voxpocketRuntime.binaryName, 'voxcpm_tts.exe');
  assert.equal(
    fs.existsSync(path.resolve(scriptsDir, '..', pins.voxpocketRuntime.patchRelativePath)),
    true,
  );
  assert.equal(
    sha256File(path.resolve(scriptsDir, '..', pins.voxpocketRuntime.patchRelativePath)),
    pins.voxpocketRuntime.patchSha256,
  );
  for (const tool of [
    pins.voxpocketRuntime.jsonTarball,
    pins.voxpocketRuntime.buildTools.cmake,
    pins.voxpocketRuntime.buildTools.ninja,
  ]) {
    assert.match(tool.sha256, /^[0-9a-f]{64}$/);
    assert.match(tool.url, /^https:\/\/github\.com\//);
  }
  for (const [licensePath] of pins.voxpocketRuntime.licenseFiles) {
    assert.equal(fs.existsSync(path.resolve(scriptsDir, '..', licensePath)), true);
  }
  assert.equal(pins.whisperRuntime.version, '0.1.0-b5907');
  assert.equal(pins.whisperRuntime.upstreamCommit, '5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec');
  assert.equal(pins.whisperRuntime.binaryName, 'whisper-cli.exe');
  assert.deepEqual(pins.whisperRuntime.vulkanBuildTools.map((tool) => tool.name).sort(), [
    'glslang',
    'libvulkan-headers',
    'libvulkan-loader',
    'shaderc',
    'spirv-headers',
    'spirv-tools',
  ]);
  for (const tool of pins.whisperRuntime.vulkanBuildTools) {
    assert.match(tool.sha256, /^[0-9a-f]{64}$/);
    assert.match(tool.url, /^https:\/\/conda\.anaconda\.org\/conda-forge\/(win-64|noarch)\//);
    assert.equal(tool.url.endsWith(`/${tool.archiveName}`), true);
  }
  assert.equal(pins.providerSandbox.version, '0.1.0');
  assert.equal(pins.providerSandbox.toolchain, '1.100.0');
  assert.equal(pins.providerSandbox.binaryName, 'kator-provider-sandbox.exe');

  const pin = pins.onnxruntime;
  const cacheDir = toolCacheDirectory(root, 'onnxruntime', pin);
  fs.mkdirSync(cacheDir, { recursive: true });
  const libraryPath = path.join(cacheDir, 'onnxruntime.dll');
  fs.writeFileSync(libraryPath, 'verified onnx runtime library');
  writeToolMetadata(cacheDir, {
    target,
    tool: 'onnxruntime',
    pin,
    binaryRelativePath: 'onnxruntime.dll',
  });
  const verified = verifyPreparedTool(cacheDir, { target, tool: 'onnxruntime', pin });
  assert.equal(verified.ok, true);
  assert.equal(verified.metadata.binarySha256, sha256File(libraryPath));

  fs.writeFileSync(libraryPath, 'tampered onnx runtime library');
  const tampered = verifyPreparedTool(cacheDir, { target, tool: 'onnxruntime', pin });
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason, /digest/);

  fs.writeFileSync(libraryPath, 'verified onnx runtime library');
  fs.mkdirSync(path.join(cacheDir, 'lib'), { recursive: true });
  fs.copyFileSync(libraryPath, path.join(cacheDir, 'lib', 'onnxruntime.dll'));
  writeToolMetadata(cacheDir, {
    target,
    tool: 'onnxruntime',
    pin,
    binaryRelativePath: 'lib/onnxruntime.dll',
  });
  const wrongPath = verifyPreparedTool(cacheDir, { target, tool: 'onnxruntime', pin });
  assert.equal(wrongPath.ok, false);
  assert.match(wrongPath.reason, /not valid for this tool/);
});

test('prepared VoxPocket build is keyed by its build inputs and verifies every file', (t) => {
  const pin = RUNTIME_TARGETS['win32-x64'].voxpocketRuntime;
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-vox-cache-'));
  t.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }));
  const inputs = voxpocketBuildInputs(pin, { cpu: ['-DVOXCPM_CUDA=OFF'] });
  const cacheDir = voxpocketCacheDirectory(cacheRoot, pin, inputs);
  assert.notEqual(
    cacheDir,
    voxpocketCacheDirectory(cacheRoot, pin, voxpocketBuildInputs(pin, { cpu: ['-DOTHER=ON'] })),
  );
  fs.mkdirSync(path.join(cacheDir, 'cpu'), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'cpu', pin.binaryName), 'cpu build');
  fs.writeFileSync(path.join(cacheDir, 'cpu', 'vcruntime140.dll'), 'vc runtime');
  fs.writeFileSync(path.join(cacheDir, 'GGML-LICENSE.txt'), 'license');
  const metadata = writeVoxpocketMetadata(cacheDir, {
    target: 'win32-x64',
    pin,
    buildInputs: inputs,
    build: { builtAt: 'test' },
  });
  assert.deepEqual(metadata.variants, ['cpu']);
  assert.equal(Object.keys(metadata.files).length, 3);
  assert.equal(findPreparedVoxpocket(cacheRoot, { target: 'win32-x64', pin })?.ok, true);

  fs.writeFileSync(path.join(cacheDir, 'cpu', 'vcruntime140.dll'), 'tampered');
  assert.equal(findPreparedVoxpocket(cacheRoot, { target: 'win32-x64', pin }), null);
});

test('a prepared VoxPocket build packages its CUDA worker and verifies its cuBLAS files', (t) => {
  const pin = RUNTIME_TARGETS['win32-x64'].voxpocketRuntime;
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-vox-cache-'));
  t.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }));
  const inputs = voxpocketBuildInputs(pin, { cuda: [] }, { version: '13.2.1' });
  assert.notDeepEqual(inputs, voxpocketBuildInputs(pin, { cuda: [] }, { version: '13.3.0' }));
  const cacheDir = voxpocketCacheDirectory(cacheRoot, pin, inputs);
  for (const variant of ['cpu', 'vulkan', 'cuda']) {
    fs.mkdirSync(path.join(cacheDir, variant), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, variant, pin.binaryName), `${variant} build`);
  }
  const cublas = path.join(cacheDir, 'cuda', 'cublas64_13.dll');
  fs.writeFileSync(cublas, 'cublas');
  writeVoxpocketMetadata(cacheDir, { target: 'win32-x64', pin, buildInputs: inputs, build: {} });
  const prepared = findPreparedVoxpocket(cacheRoot, { target: 'win32-x64', pin });
  assert.deepEqual(prepared?.metadata.variants, ['cpu', 'vulkan', 'cuda']);
  assert.ok(prepared.metadata.files['cuda/cublas64_13.dll']);

  const slim = withoutCudaVariant(prepared).metadata;
  assert.deepEqual(slim.variants, ['cpu', 'vulkan']);
  assert.equal(
    Object.keys(slim.files).some((file) => file.startsWith('cuda/')),
    false,
  );

  // The separate CUDA package must be re-pinned whenever the voice worker version changes.
  const contract = fs.readFileSync(
    path.resolve(scriptsDir, '..', 'packages', 'contracts', 'src', 'local-models.ts'),
    'utf8',
  );
  assert.equal(/workerVersion: '([^']+)'/.exec(contract)?.[1], pin.version);

  fs.rmSync(cublas);
  assert.equal(findPreparedVoxpocket(cacheRoot, { target: 'win32-x64', pin }), null);
});

test('the CUDA toolkit lookup rejects missing, unsupported and incomplete installs', (t) => {
  const root = scratch(t);
  assert.throws(() => findCudaToolkit(path.join(root, 'absent')), /--without-cuda/);
  fs.mkdirSync(path.join(root, 'bin', 'x64'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'nvcc.exe'), '');
  const version = (value) =>
    fs.writeFileSync(path.join(root, 'version.json'), JSON.stringify({ cuda: { version: value } }));
  version('12.4.0');
  assert.throws(() => findCudaToolkit(root), /12\.4\.0/);
  version('13.2.1');
  assert.throws(() => findCudaToolkit(root), /cublas64_13\.dll/);
  for (const dll of CUDA_RUNTIME_DLLS) fs.writeFileSync(path.join(root, 'bin', 'x64', dll), '');
  assert.throws(() => findCudaToolkit(root), /EULA/);
  fs.writeFileSync(path.join(root, 'EULA.txt'), 'terms');
  assert.deepEqual(Object.keys(findCudaToolkit(root).dlls), CUDA_RUNTIME_DLLS);
});

test('a prepared VoxPocket build with an unshipped variant is not reused', (t) => {
  const pin = RUNTIME_TARGETS['win32-x64'].voxpocketRuntime;
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-vox-cache-'));
  t.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }));
  const inputs = voxpocketBuildInputs(pin, { cpu: [] });
  const cacheDir = voxpocketCacheDirectory(cacheRoot, pin, inputs);
  for (const variant of ['cpu', 'metal']) {
    fs.mkdirSync(path.join(cacheDir, variant), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, variant, pin.binaryName), `${variant} build`);
  }
  writeVoxpocketMetadata(cacheDir, { target: 'win32-x64', pin, buildInputs: inputs, build: {} });
  assert.equal(findPreparedVoxpocket(cacheRoot, { target: 'win32-x64', pin }), null);
});

test('a prepared whisper.cpp build needs both its CPU and Vulkan builds and no others', (t) => {
  const pin = RUNTIME_TARGETS['win32-x64'].whisperRuntime;
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-whisper-cache-'));
  t.after(() => fs.rmSync(cacheRoot, { recursive: true, force: true }));
  const inputs = whisperBuildInputs(pin, {
    cpu: ['-DGGML_VULKAN=OFF'],
    vulkan: ['-DGGML_VULKAN=ON'],
  });
  const cacheDir = whisperCacheDirectory(cacheRoot, pin, inputs);
  const write = (variants) => {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    for (const variant of variants) {
      fs.mkdirSync(path.join(cacheDir, variant), { recursive: true });
      fs.writeFileSync(path.join(cacheDir, variant, pin.binaryName), `${variant} build`);
    }
    fs.writeFileSync(path.join(cacheDir, 'WHISPER-CPP-LICENSE.txt'), 'license');
    return writeWhisperMetadata(cacheDir, {
      target: 'win32-x64',
      pin,
      buildInputs: inputs,
      build: {},
    });
  };
  assert.deepEqual(write(['cpu', 'vulkan']).variants, ['cpu', 'vulkan']);
  assert.equal(findPreparedWhisper(cacheRoot, { target: 'win32-x64', pin })?.ok, true);

  write(['cpu']);
  assert.equal(findPreparedWhisper(cacheRoot, { target: 'win32-x64', pin }), null);

  write(['cpu', 'vulkan', 'cuda']);
  assert.equal(findPreparedWhisper(cacheRoot, { target: 'win32-x64', pin }), null);
});

test('release versions follow SemVer order', () => {
  const ordered = ['0.1.0-alpha', '0.1.0-alpha.1', '0.1.0-alpha.2', '0.1.0-alpha.10', '0.1.0-beta'];
  ordered.push('0.1.0', '0.1.1-alpha.1', '0.2.0', '0.10.0', '1.0.0');
  for (let left = 0; left < ordered.length; left += 1) {
    for (let right = 0; right < ordered.length; right += 1) {
      const order = Math.sign(compareVersions(ordered[left], ordered[right]));
      assert.equal(order, Math.sign(left - right), `${ordered[left]} and ${ordered[right]}`);
    }
  }
  assert.throws(() => compareVersions('v1.0.0', '1.0.0'), /Invalid version/);
});

function signer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = Buffer.from(`key-${Math.random()}`.padEnd(8).slice(-8));
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const text = (...lines) => Buffer.from(`${lines.join('\n')}\n`).toString('base64');
  return {
    publicKey: text(
      'untrusted comment: x',
      Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64'),
    ),
    sign(data, version) {
      const body = sign(null, createHash('blake2b512').update(data).digest(), privateKey);
      const comment = `timestamp:1\tfile:a.exe\tversion:${version}`;
      const global = sign(null, Buffer.concat([body, Buffer.from(comment)]), privateKey);
      return text(
        'untrusted comment: x',
        Buffer.concat([Buffer.from('ED'), id, body]).toString('base64'),
        `trusted comment: ${comment}`,
        global.toString('base64'),
      );
    },
  };
}

test('update signatures must match the key, the file and the version', () => {
  const kator = signer();
  const data = Buffer.from('installer');
  const signature = kator.sign(data, '1.0.0');
  const check = (changes) =>
    verifyUpdateSignature({
      data,
      signature,
      publicKey: kator.publicKey,
      version: '1.0.0',
      ...changes,
    });
  check({});
  assert.throws(() => check({ data: Buffer.from('changed') }), /not valid/);
  assert.throws(() => check({ publicKey: signer().publicKey }), /different key/);
  assert.throws(() => check({ version: '1.0' }), /not for version/);
  const relabelled = Buffer.from(signature, 'base64')
    .toString()
    .replace('version:1.0.0', 'version:2.0.0');
  assert.throws(
    () => check({ signature: Buffer.from(relabelled).toString('base64'), version: '2.0.0' }),
    /not valid/,
  );
  assert.throws(() => check({ signature: '' }), /Unsupported/);
});

test('a feed is offered only when everything it points to is published and intact', async () => {
  const kator = signer();
  const base = `${RELEASES_URL}/v1.0.0`;
  const files = { [`${base}/update.exe`]: Buffer.from('installer') };
  const components = {};
  for (const { name, runtimePath } of RUNTIME_COMPONENTS) {
    const url = `${base}/${name}.pack.zst`;
    files[url] = Buffer.from(name);
    components[runtimePath] = {
      url,
      size: name.length,
      sha256: createHash('sha256').update(name).digest('hex'),
    };
  }
  const feed = updateFeed({
    version: '1.0.0',
    url: `${base}/update.exe`,
    signature: kator.sign(files[`${base}/update.exe`], '1.0.0'),
    size: 9,
    components,
  });
  const check = (changes) =>
    verifyPublishedFeed({
      feed,
      version: '1.0.0',
      current: { version: '0.9.0' },
      publicKey: kator.publicKey,
      download: async (url) => files[url],
      ...changes,
    });
  await check({});
  await check({ current: null });
  await check({ current: feed });
  await assert.rejects(check({ current: { version: '1.0.1' } }), /older than/);
  await assert.rejects(check({ version: '1.0.1' }), /not 1\.0\.1/);
  await assert.rejects(check({ feed: { ...feed, components: {} } }), /missing/);
  await assert.rejects(
    check({
      download: async (url) => (url.includes('ffmpeg') ? Buffer.from('FFMPEG') : files[url]),
    }),
    /ffmpeg archive does not match/,
  );
  const elsewhere = structuredClone(feed);
  elsewhere.components.node.url = 'https://example.com/node.pack.zst';
  await assert.rejects(check({ feed: elsewhere }), /Unexpected download/);
});

test('packaging refuses an unrelated existing directory and preserves its sentinel file', (t) => {
  const root = scratch(t);
  const unrelated = path.join(root, 'unrelated');
  fs.mkdirSync(unrelated);
  const sentinel = path.join(unrelated, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'keep me');

  const result = spawnSync(
    process.execPath,
    [packageScript, '--out', unrelated, '--allow-missing-tools'],
    { encoding: 'utf8' },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to delete an existing directory/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep me');
  assert.deepEqual(fs.readdirSync(unrelated), ['sentinel.txt']);
});

test('packaging refuses a symlinked staging path and preserves its target', (t) => {
  const root = scratch(t);
  const target = path.join(root, 'target');
  fs.mkdirSync(target);
  const sentinel = path.join(target, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'keep me');
  const link = path.join(root, 'link');
  try {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    t.skip(`Symlink creation is unavailable: ${error instanceof Error ? error.message : error}`);
    return;
  }

  const result = spawnSync(process.execPath, [packageScript, '--out', link], {
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic link|symlink/i);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep me');
});
