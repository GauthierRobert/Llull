import { expect, test } from './electronApp';
import { WEBGL_RENDERER_PROBE } from '../../desktop/src/graphics';

/** The app asks Chromium for the discrete GPU, and the probe behind Help > Graphics names the renderer of the window. */
test('starts with the discrete GPU switch and can name the GPU that draws', async ({ app, page }) => {
  expect(await app.evaluate(({ app: electronApp }) => electronApp.commandLine.hasSwitch('force_high_performance_gpu'))).toBe(true);
  expect(await page.evaluate(WEBGL_RENDERER_PROBE)).toMatch(/\S/);
});
