import type { Page } from '@playwright/test';
import { expect, startApp, test } from './electronApp';

/**
 * End-to-end: the Data panel's readings and the Manufacturing all-clear, which need the desktop app's backend (it holds the series store
 * that sample_live_values polls, and the kernel check_machining runs on).
 */

const NOW = Date.now();
const CSV = [
  'time,temp_a,temp_b',
  ...[3, 2, 1, 0].map((m, i) => `${new Date(NOW - m * 60_000).toISOString()},${20 + i * 10},${60 + i * 7}`),
].join('\n');

async function run(page: Page, name: string, params: Record<string, unknown>): Promise<{ affected: string[]; summary: string }> {
  return page.evaluate(
    async ([n, p]) => {
      const token = window.localStorage.getItem('llull.apiToken') ?? '';
      const response = await fetch('/command', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: n, params: p }),
      });
      return (await response.json()) as { affected: string[]; summary: string };
    },
    [name, params] as const,
  );
}

async function openPanel(page: Page, label: string): Promise<void> {
  const tab = page.getByRole('tab', { name: new RegExp(`^${label}`) });
  if (await tab.isVisible()) return tab.click();
  await page.getByRole('button', { name: 'More panels' }).click();
  await page
    .locator('#rail-more-panel')
    .getByRole('button', { name: new RegExp(`^${label}`) })
    .click();
}

test('the Data panel lists live readings on the colour scale, and a clean block passes the machining checks', async ({ page }) => {
  test.setTimeout(180_000);
  await startApp(page);
  await page.getByRole('button', { name: 'Show browser panel' }).click();
  const boxes: string[] = [];
  for (const [tag, x] of [
    ['temp_a', 0],
    ['temp_b', 3],
  ] as const) {
    const id = (await run(page, 'add_box', { size: [2, 2, 2], position: [x, 0, 0] })).affected[0] ?? '';
    await run(page, 'set_entity_name', { id, name: tag === 'temp_a' ? 'Pump housing' : 'Motor casing', tags: [tag] });
    boxes.push(id);
  }
  await run(page, 'bind_data_source', { id: 'src', name: 'plant', text: CSV });
  for (const tag of ['temp_a', 'temp_b']) await run(page, 'set_tag_binding', { id: `b_${tag}`, sourceId: 'src', tag });
  await run(page, 'colour_by_live_value', { id: 'map', preset: 'viridis', min: 0, max: 100 });
  await openPanel(page, 'Data');
  await expect(page.getByTestId('workflow-step-colours')).toHaveAttribute('aria-label', /Colour: map/);
  const readings = page.getByRole('list', { name: 'Readings, highest first' }).getByRole('button');
  await expect(readings).toHaveCount(2, { timeout: 20_000 });
  // The latest samples: temp_b 81, temp_a 50 (highest first).
  await expect(readings.nth(0)).toContainText('Motor casing');
  await expect(page.getByTestId(`twin-reading-value-${boxes[0] ?? ''}`)).toHaveText('50');
  await readings.nth(1).click();
  await expect(readings.nth(1)).toHaveAttribute('aria-pressed', 'true');

  await openPanel(page, 'Manufacturing');
  await page.getByTestId('ftr-run').click();
  await expect(page.getByTestId('ftr-all-clear')).toBeVisible();
});
