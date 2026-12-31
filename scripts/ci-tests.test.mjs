import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedPaths, suites } from './ci-tests.mjs';
import { weightedShards } from './weighted-shards.mjs';

const web = 'apps/web/src/App.tsx';
const server = 'apps/server/src/index.ts';
const names = (paths) => suites(paths).map((job) => job.suite);
test('app changes include shared checks and both sides of a move', () => {
  assert.deepEqual(names([web]), ['shared', 'web']);
  assert.deepEqual(names([server]), ['shared', ...Array(4).fill('server')]);
  assert.deepEqual(suites([web, server]), suites([]));
  assert.deepEqual(names(['README.md', 'docs/01-product.md']), ['shared']);
});

test('main, missing base, shared and unrecognized changes run all suites', () => {
  const all = suites([]);
  assert.deepEqual(
    all.slice(2).map((job) => job.shard),
    ['1/4', '2/4', '3/4', '4/4'],
  );
  for (const base of [undefined, 'bad', '0'.repeat(40)]) {
    assert.deepEqual(suites(changedPaths(base)), all);
  }
  for (const path of [
    'packages/kator-core/src/a.ts',
    'packages/contracts/src/a.ts',
    'pnpm-lock.yaml',
    'apps/web/package.json',
    'scripts/run.mjs',
    '.github/workflows/ci.yml',
    'unknown',
  ]) {
    assert.deepEqual(suites([web, path]), all);
  }
});

test('shards are deterministic, balance long files and include new files exactly once', () => {
  const weights = { a: 10, b: 6, c: 4 };
  const files = ['d', 'b', 'a', 'c', 'e'];
  const shards = weightedShards(files, 2, weights);
  assert.deepEqual(shards, [
    ['a', 'd'],
    ['b', 'c', 'e'],
  ]);
  assert.deepEqual(weightedShards(files.reverse(), 2, weights), shards);
});

test('both Linux and Windows server weight tables produce deterministic complete 4-shard coverage', () => {
  const serverSrc = path.resolve(import.meta.dirname, '../apps/server/src');
  const discovered = fs
    .readdirSync(serverSrc, { recursive: true })
    .filter((entry) => typeof entry === 'string' && /\.test\.[cm]?[jt]sx?$/.test(entry))
    .map((entry) => `src/${entry.replaceAll('\\', '/')}`)
    .sort();
  assert.ok(discovered.length > 0);
  for (const table of ['server-durations.json', 'server-durations-win32.json']) {
    const weights = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, table), 'utf8'));
    for (const [key, value] of Object.entries(weights)) {
      assert.ok(key.startsWith('src/'), `${table}: unexpected key ${key}`);
      assert.ok(Number.isInteger(value) && value > 1, `${table}: invalid weight ${key}=${value}`);
    }
    const forward = weightedShards(discovered, 4, weights);
    const reversed = weightedShards([...discovered].reverse(), 4, weights);
    assert.deepEqual(reversed, forward, `${table}: shard assignment must be order-independent`);
    const flat = forward.flat().sort();
    assert.deepEqual(flat, discovered, `${table}: shards must cover every file exactly once`);
  }
});
