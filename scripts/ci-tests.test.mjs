import assert from 'node:assert/strict';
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
