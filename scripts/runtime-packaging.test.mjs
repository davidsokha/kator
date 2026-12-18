import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  sha256File,
  TOOL_METADATA_FILE,
  toolCacheDirectory,
  verifyPreparedTool,
  writeToolMetadata,
} from './runtime-cache.mjs';
import { RUNTIME_TARGETS } from './runtime-pins.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const packageScript = path.join(scriptsDir, 'package-runtime.mjs');

function scratch(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-packaging-test-'));
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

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
  assert.equal(pins.voxpocketRuntime.version, '0.1.0-e5b8953');
  assert.equal(pins.voxpocketRuntime.upstreamCommit, 'e5b89534e379c79b923c9969b79c3858d140bedb');
  assert.equal(pins.voxpocketRuntime.binaryName, 'voxcpm_tts.exe');
  assert.equal(
    fs.existsSync(path.resolve(scriptsDir, '..', pins.voxpocketRuntime.patchRelativePath)),
    true,
  );
  for (const [licensePath] of pins.voxpocketRuntime.licenseFiles) {
    assert.equal(fs.existsSync(path.resolve(scriptsDir, '..', licensePath)), true);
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
