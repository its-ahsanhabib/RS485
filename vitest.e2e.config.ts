import { defineConfig } from 'vitest/config';

/** Browser tests: drive the built app in Chrome. Run with `npm run test:e2e` (it builds first). */
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    environment: 'node',
    globalSetup: ['e2e/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 45_000,
    hookTimeout: 60_000,
    retry: 1, // a browser can be slow once; a real bug fails twice
    reporters: ['default'],
  },
});
