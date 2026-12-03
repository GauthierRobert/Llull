import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, startApp, test } from './electronApp';

/**
 * End-to-end (09 EXP VC-EXP-16): exploded mode in the desktop app with its backend. Three bodies arrive through `llull --app` (the agent
 * path), the Explode button of the 3D viewport pulls them apart, the Distance slider and the Direction change what is drawn, and a view
 * switched off from the CLI releases the button (live sync). Set LLULL_SHOTS=<dir> to keep a screenshot after each step.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.env['LLULL_SHOTS'];
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

const status = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('contentinfo', { name: 'Document status' });
const button = (page: Page, name: string): ReturnType<Page['getByRole']> => page.getByRole('button', { name, exact: true });

/** Runs one `llull --app` command against the app of this test (found through the isolated HOME of the fixture). */
function llullApp(profile: string, ...args: string[]): string {
  return execFileSync(process.execPath, [path.join(repositoryRoot, 'server/bin/llull.cjs'), '--app', ...args], {
    env: { ...process.env, HOME: profile, USERPROFILE: profile },
    encoding: 'utf8',
  });
}

const viewportPixels = async (page: Page): Promise<Buffer> => page.locator('canvas').first().screenshot();

test('exploded mode: Explode button, distance slider, direction, and switch-off from the CLI', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await startApp(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const profile = testInfo.outputPath('profile');

  llullApp(profile, 'add_box', 'size=[20,20,6]', 'position=[0,0,0]');
  llullApp(profile, 'add_box', 'size=[20,20,4]', 'position=[0,0,19]');
  llullApp(profile, 'add_sphere', 'radius=4', 'position=[16,0,10]');
  await expect(status(page)).toContainText('Entities3');

  await button(page, 'Show view options').click();
  await button(page, 'Fit all into view').click();
  const explode = button(page, 'Explode');
  await expect(explode).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(1500);
  const assembled = await viewportPixels(page);
  await shot(page, '00-assembled');

  await explode.click();
  await expect(explode).toHaveAttribute('aria-pressed', 'true');
  await expect(status(page)).toContainText('auto_explode: radial exploded view of 3 of 3 bodies');
  const slider = page.getByLabel('Explode distance');
  await expect(slider).toHaveValue('1');
  await page.waitForTimeout(1500);
  const exploded = await viewportPixels(page);
  expect(exploded.equals(assembled)).toBe(false);
  await shot(page, '01-exploded');

  // One arrow key = one committed step of the slider (0.05).
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(status(page)).toContainText("set_active_exploded_view: showing 'explode-auto' at scale 1.05");
  await expect(slider).toHaveValue('1.05');

  await page.getByLabel('Explode direction').selectOption('z');
  await expect(status(page)).toContainText('auto_explode: axis exploded view');
  await expect(page.getByLabel('Explode direction')).toHaveValue('z');
  await expect(slider).toHaveValue('1.05');
  await shot(page, '02-along-z');

  // The agent switches the view off: the app follows over the live document.
  llullApp(profile, 'set_active_exploded_view');
  await expect(explode).toHaveAttribute('aria-pressed', 'false');
  await expect(slider).toHaveCount(0);
  await page.waitForTimeout(1500);
  await shot(page, '03-assembled-again');

  await explode.click();
  await expect(explode).toHaveAttribute('aria-pressed', 'true');
  await explode.click();
  await expect(explode).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});
