import { defineConfig } from 'vitest/config';

// Tests that drive a real browser (Chromium through Playwright): `pnpm test:browser`.
export default defineConfig({
  test: {
    include: ['tests/browser/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/setup/postgres.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
