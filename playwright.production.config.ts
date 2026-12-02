import { defineConfig, devices } from '@playwright/test';

/**
 * Production-scenario UI gate (tests/production/ui.gate.ts): the engineering-office scenarios driven through the renderer (Vite dev
 * server, Chromium) like an engineer would. Run: npm run production:ui
 * `LLULL_CHROMIUM` = path of a Chromium binary to drive instead of the build Playwright downloads.
 */
const chromiumPath = process.env['LLULL_CHROMIUM'];
const launchOptions =
  chromiumPath === undefined || chromiumPath === '' ? {} : { launchOptions: { executablePath: chromiumPath, args: ['--no-sandbox'] } };

export default defineConfig({
  testDir: './tests/production',
  testMatch: 'ui.gate.ts',
  timeout: 900_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: 'http://localhost:5173', viewport: { width: 1600, height: 1000 }, acceptDownloads: true, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 1000 }, ...launchOptions } }],
  webServer: {
    command: 'npm run dev -- --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
