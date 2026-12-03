import type { Page } from '@playwright/test';
import { expect, startApp, test } from './electronApp';

/** W5G: under frameloop="demand" the 3D canvas must stop requesting frames when nothing moves — gizmo shown or not. */

declare global {
  interface Window {
    __animationFrames: number;
  }
}

const animationFrames = (page: Page): Promise<number> => page.evaluate(() => window.__animationFrames);

/** Frames requested until two consecutive 1 s windows request none. */
async function framesUntilIdle(page: Page): Promise<number> {
  const start = await animationFrames(page);
  let previous = start;
  for (let second = 0; second < 40; second++) {
    await page.waitForTimeout(1000);
    const now = await animationFrames(page);
    if (now === previous) return now - start;
    previous = now;
  }
  throw new Error('render loop never went idle');
}

test('selected entity idles, and the view idles right after a zoom and an orbit even zoomed far out', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && message.text().includes('TransformControls')) errors.push(message.text());
  });
  await page.addInitScript(() => {
    window.__animationFrames = 0;
    const requestFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      window.__animationFrames++;
      return requestFrame(callback);
    };
  });
  await startApp(page);
  await page.getByRole('button', { name: 'Solid', exact: true }).click();
  await page.getByRole('button', { name: 'Box', exact: true }).click();
  await expect(page.getByRole('contentinfo', { name: 'Document status' })).toContainText('Selection1 entity');
  await framesUntilIdle(page);
  const idleStart = await animationFrames(page);
  await page.waitForTimeout(2000);
  expect(await animationFrames(page)).toBe(idleStart);

  const canvas = (await page.locator('canvas').first().boundingBox())!;
  // 200 wheel notches at the centre, dispatched in-page: one by one through the input pipeline they wait for a frame each, which takes
  // minutes on a software-rendered display (xvfb).
  await page
    .locator('canvas')
    .first()
    .evaluate(
      (element, at) => {
        for (let wheel = 0; wheel < 200; wheel++)
          element.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
      },
      { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 },
    );
  await framesUntilIdle(page);

  await page.mouse.move(canvas.x + 60, canvas.y + canvas.height - 60);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 200, canvas.y + canvas.height - 100, { steps: 10 });
  await page.mouse.up();
  // Navigation is direct (no damping coast): the view idles as soon as the drag ends, at any distance.
  expect(await framesUntilIdle(page)).toBeLessThan(150);
  expect(errors).toEqual([]);
});
