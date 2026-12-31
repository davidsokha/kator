import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { weightedShards } from './scripts/weighted-shards.mjs';
import durations from './scripts/server-durations.json' with { type: 'json' };
import win32Durations from './scripts/server-durations-win32.json' with { type: 'json' };
import { configDefaults, defineConfig } from 'vitest/config';

const serverDurations = process.platform === 'win32' ? win32Durations : durations;

class ServerSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const paths = files.map((file) => relative(root, file.moduleId).replaceAll('\\', '/'));
    const selected = new Set(weightedShards(paths, shard.count, serverDurations)[shard.index - 1]);
    return files.filter((_, index) => selected.has(paths[index]));
  }
}

export default defineConfig({
  resolve: {
    conditions: ['development'],
  },
  // Compiled copies of old tests can remain in dist; only the sources are tests.
  test: {
    ...(process.cwd().replaceAll('\\', '/').endsWith('/apps/server')
      ? { sequence: { sequencer: ServerSequencer } }
      : {}),
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Starting processes and writing files is slower on Windows, and packages are tested at once.
    ...(process.platform === 'win32'
      ? { maxWorkers: '50%', testTimeout: 30_000, hookTimeout: 60_000 }
      : {}),
  },
});
