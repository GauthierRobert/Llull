import { defineConfig, devices } from '@playwright/test';

/**
 * Display quality gate (tests/quality/*.gate.ts): opens every corpus document in the renderer (Vite dev server, Chromium).
 * Run after `npm run quality:step`: npm run quality:display
 * `LLULL_CHROMIUM` = path of a Chromium binary to drive instead of the build Playwright downloads (a container or an offline machine
 * that ships its own): the gate then runs without `npx playwright install`.
 */
const chromiumPath = process.env['LLULL_CHROMIUM'];
const launchOptions =
  chromiumPath === undefined || chromiumPath === '' ? {} : { launchOptions: { executablePath: chromiumPath, args: ['--no-sandbox'] } };

export default defineConfig({
  testDir: './tests/quality',
  testMatch: '*.gate.ts',
  timeout: 300_000,
  expect: { timeout: 10_000 },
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
