import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect, test as base, type ElectronApplication, type Page } from '@playwright/test';

/**
 * End-to-end fixture: the built desktop app (`desktop/dist/main.js`, which starts `server/dist` and serves `dist/`) in Electron, with its
 * backend, the way a user runs llull (LC1: no browser path). Every test gets a fresh app with its own HOME / user-data folder, so it starts
 * on an empty document with nothing remembered. Build first: `npm --prefix desktop run build`; Linux without a display: `xvfb-run -a`.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktopDirectory = path.join(repositoryRoot, 'desktop');
/** The `electron` package exports the path of its binary. */
const electronBinary = createRequire(path.join(desktopDirectory, 'package.json'))('electron') as string;

/** Environment of the app: the caller's, isolated from the user's profile (`~/.llull`, Electron user data, the vault). */
function isolatedEnvironment(profile: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && key !== 'NODE_OPTIONS') environment[key] = value;
  // The mesh kernel unless the caller picks one: CI does not build the native llull-kernel, and a fallback would show a "degraded" chip.
  return {
    LLULL_KERNEL: 'manifold',
    ...environment,
    HOME: profile,
    USERPROFILE: profile,
    APPDATA: profile,
    XDG_CONFIG_HOME: path.join(profile, '.config'),
    // The main bundle also loads the backend's live-document module, which would otherwise open a recovery folder next to desktop/dist.
    LLULL_RECOVERY_DIR: path.join(profile, 'recovery'),
  };
}

export const test = base.extend<{ app: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads a fixture's dependencies from this destructuring; `app` has none
  app: async ({}, provide, testInfo) => {
    const app = await _electron.launch({
      executablePath: electronBinary,
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), desktopDirectory],
      env: isolatedEnvironment(testInfo.outputPath('profile')),
      timeout: 60_000,
    });
    await provide(app);
    // `app.exit` skips the unsaved-changes prompt of a normal quit (it would wait for a click) and ends the backend with the app.
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined);
    await app.close().catch(() => undefined);
  },
  page: async ({ app }, provide) => {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.waitForLoadState('domcontentloaded');
    await provide(page);
  },
});

export { expect };

/**
 * Reloads the app window so the init scripts a test added (`captureDownloads`, frame counters) run before the app boots. The backend and
 * its (empty) live document stay; the token survives in the window's storage.
 */
export async function startApp(page: Page): Promise<void> {
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  // Connected to the live document (its opening snapshot is the first event), so a first action is not overtaken by that snapshot.
  await expect(page.getByRole('contentinfo', { name: 'Document status' })).toContainText('Live', { timeout: 30_000 });
}
