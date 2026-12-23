import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['development'],
  },
  // Compiled copies of old tests can remain in dist; only the sources are tests.
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    // Starting processes and writing files is slower on Windows, and packages are tested at once.
    ...(process.platform === 'win32'
      ? { maxWorkers: '50%', testTimeout: 30_000, hookTimeout: 60_000 }
      : {}),
  },
});
