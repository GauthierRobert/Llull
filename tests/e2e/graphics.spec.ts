import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, startApp, test } from './electronApp';
import { WEBGL_RENDERER_PROBE } from '../../desktop/src/graphics';

/** The app asks Chromium for the discrete GPU, and the probe behind Help > Graphics names the renderer of the window. */
test('starts with the discrete GPU switch and can name the GPU that draws', async ({ app, page }) => {
  expect(await app.evaluate(({ app: electronApp }) => electronApp.commandLine.hasSwitch('force_high_performance_gpu'))).toBe(true);
  expect(await app.evaluate(({ app: electronApp }) => electronApp.commandLine.hasSwitch('ignore-gpu-blocklist'))).toBe(true);
  expect(await page.evaluate(WEBGL_RENDERER_PROBE)).toMatch(/\S/);
});

/** Save image… goes to the backend, which draws on the GPU when llull-compute is there (the window itself has no native raster). */
test('Save image… downloads a PNG drawn by the backend', async ({ page }, testInfo) => {
  await startApp(page);
  const profile = testInfo.outputPath('profile');
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../server/bin/llull.cjs');
  execFileSync(process.execPath, [cli, '--app', 'add_box', 'size=[20,20,6]'], {
    env: { ...process.env, HOME: profile, USERPROFILE: profile },
  });
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Save image…' }).click();
  const request = page.waitForRequest((sent) => sent.url().endsWith('/command') && (sent.postData() ?? '').includes('render_view'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await request;
  await expect(page.locator('.save-image__status')).toContainText('.png', { timeout: 30_000 });
});
