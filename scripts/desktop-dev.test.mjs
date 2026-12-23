import { publishEngine } from './desktop-dev-engines.mjs';
import { sha256File } from './runtime-cache.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cargoDevEnv, devConfig } from './desktop-dev-config.mjs';

test('only Rust intermediates are shared within a repository', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-dev-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: root };
  const cache = (folder) => cargoDevEnv(folder, env);
  assert.deepEqual(cache(root), {});
  execFileSync('git', ['init', '--quiet', root]);
  const first = cache(root);
  assert.deepEqual(Object.keys(first), ['CARGO_BUILD_BUILD_DIR']);
  const sub = path.join(root, 'desktop');
  fs.mkdirSync(sub);
  assert.deepEqual(cache(sub), first);
  execFileSync('git', ['init', '--quiet', sub]);
  assert.notDeepEqual(cache(sub), first);
});

test('honors explicit build locations and disables resource copying only in dev', () => {
  for (const key of ['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR']) {
    assert.deepEqual(cargoDevEnv(process.cwd(), { [key]: 'custom' }), {});
  }
  assert.deepEqual(JSON.parse(devConfig), { bundle: { resources: null } });
});

test('a damaged worker never becomes available and a good copy cannot be overwritten', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kator-engine-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'cpu', 'whisper-cli.exe');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, 'fixture');
  const dest = path.join(root, 'workers', 'whisper');
  const files = { 'cpu/whisper-cli.exe': 'bad' };
  const prepared = { cacheDir: root, metadata: { files } };
  assert.throws(() => publishEngine(dest, prepared), /verification/);
  assert.equal(fs.existsSync(dest), false);
  files['cpu/whisper-cli.exe'] = sha256File(file);
  publishEngine(dest, prepared);
  assert.equal(fs.readFileSync(path.join(dest, 'cpu', 'whisper-cli.exe'), 'utf8'), 'fixture');
  assert.throws(() => publishEngine(dest, prepared), /Existing/);
});
