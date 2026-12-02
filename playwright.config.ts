import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests drive the built desktop app in Electron with its local backend (tests/e2e/electronApp.ts; LC1: no browser path).
 * Run: npm run test:e2e (builds the app first; Linux without a display: xvfb-run -a npm run test:e2e).
 */
export default defineConfig({
  testDir: './tests/e2e',
  // Each test starts the app (backend included) and renders in software under xvfb: slower than a browser tab.
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
});
