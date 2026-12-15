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
