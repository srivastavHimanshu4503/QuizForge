import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 15000,
    // All suites share one SQLite file; run files serially to avoid
    // intermittent SQLITE_BUSY / cross-suite write contention.
    fileParallelism: false,
    globalSetup: './src/test/global-setup.ts',
  },
});
