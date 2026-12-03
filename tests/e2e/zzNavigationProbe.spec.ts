import { createRequire } from 'node:module';
import path from 'node:path';
import { _electron, expect, test } from '@playwright/test';

const OUT = 'C:/Users/GAR/AppData/Local/Temp/claude/s/945699222111/scratchpad/nav';

test('navigation probe', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const desktop = path.resolve('desktop');
  const profile = testInfo.outputPath('profile');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'NODE_OPTIONS') env[k] = v;
  const app = await _electron.launch({
    executablePath: createRequire(path.join(desktop, 'package.json'))('electron') as string,
    args: [desktop, `--user-data-dir=${path.join(profile, 'ud')}`],
    env: { ...env, LLULL_KERNEL: 'manifold', HOME: profile, USERPROFILE: profile, APPDATA: profile, LLULL_RECOVERY_DIR: path.join(profile, 'rec') },
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(page.getByRole('contentinfo', { name: 'Document status' })).toContainText('Live', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Solid', exact: true }).click();
  await page.getByRole('button', { name: 'Box', exact: true }).click();
  await expect(page.getByRole('contentinfo', { name: 'Document status' })).toContainText('Selection1 entity');
  await page.keyboard.press('Escape');
  const canvas = page.locator('canvas').first();
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/0-start.png` });
  const wheel = async (x: number, y: number, n: number, dy: number): Promise<void> => {
    await canvas.evaluate(
      (el, a) => {
        for (let i = 0; i < a.n; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: a.dy, clientX: a.x, clientY: a.y, bubbles: true, cancelable: true }));
      },
      { x, y, n, dy },
    );
    await page.waitForTimeout(500);
  };
  await wheel(cx, cy, 40, 100);
  await page.screenshot({ path: `${OUT}/1-zoomed-out-40.png` });
  await wheel(cx, cy, 40, -100);
  await page.screenshot({ path: `${OUT}/2-zoomed-back-in.png` });
  await wheel(cx + 250, cy, 6, -100);
  await page.screenshot({ path: `${OUT}/3-zoom-in-right-of-centre.png` });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 200, cy + 60, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/4-orbited.png` });
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx - 300, cy - 150, { steps: 12 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}/5-panned.png` });
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => undefined);
});
