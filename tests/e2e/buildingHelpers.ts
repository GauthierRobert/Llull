import type { Page } from '@playwright/test';
import { expect, startApp } from './electronApp';

/** Shared Playwright helpers for the Building panel workflows (desktop app, tests/e2e/electronApp.ts). */

export async function openBuilding(page: Page): Promise<void> {
  await captureDownloads(page);
  await startApp(page);
  await page.getByRole('button', { name: 'Show browser panel' }).click();
  if (await page.getByRole('tab', { name: 'Building' }).isVisible()) await page.getByRole('tab', { name: 'Building' }).click();
  else {
    await page.getByRole('button', { name: 'More panels' }).click();
    await page.getByRole('button', { name: /^Building/ }).click();
  }
  await expect(page.getByTestId('building-panel')).toBeVisible();
}

/** Shows one Building view (`building-tab-<view>`): the inactive views stay mounted but hidden. */
export async function buildingTab(page: Page, view: 'model' | 'check' | 'quantities' | 'deliver'): Promise<void> {
  await page.getByTestId(`building-tab-${view}`).click();
}

export async function applyTool(page: Page, tool: string, fields: Record<string, string> = {}): Promise<void> {
  await buildingTab(page, 'model');
  await page.getByTestId('building-tool-select').selectOption(tool);
  for (const [key, value] of Object.entries(fields)) {
    const field = page.getByTestId(`tool-field-${key}`);
    const tag = await field.evaluate((element) => element.tagName);
    if (tag === 'SELECT') await field.selectOption(value);
    else if ((await field.getAttribute('type')) === 'checkbox') await field.setChecked(value === 'true');
    else await field.fill(value);
  }
  await page.getByTestId('tool-submit').click();
}

export function elementRows(page: Page, prefix: string): ReturnType<Page['locator']> {
  return page.locator(`[data-testid^="element-row-${prefix}-"]`);
}

interface CapturedDownload {
  readonly name: string;
  readonly text: string;
}

/**
 * Records every blob download the app triggers (`src/ui/download.ts`: an anchor click) as its file name and text, read back in-page, and
 * keeps it from reaching Electron (whose save dialog would wait for a click). Takes effect at the next load: call before `startApp`.
 */
export async function captureDownloads(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const captured: Array<Promise<{ name: string; text: string }>> = [];
    Object.assign(window, { __downloads: captured });
    // The blob itself, by object URL: the app's content security policy does not let the page fetch `blob:` URLs.
    const blobs = new Map<string, Blob>();
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource): string => {
      const url = createObjectURL(object);
      if (object instanceof Blob) blobs.set(url, object);
      return url;
    };
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement): void {
      const blob = blobs.get(this.href);
      if (blob === undefined) return originalClick.call(this);
      const name = this.download;
      captured.push(blob.text().then((text) => ({ name, text })));
    };
  });
}

/** The download `trigger` starts. */
export async function downloadText(page: Page, trigger: () => Promise<void>): Promise<CapturedDownload> {
  const before = await page.evaluate(() => (window as unknown as { __downloads: unknown[] }).__downloads.length);
  await trigger();
  await page.waitForFunction((count) => (window as unknown as { __downloads: unknown[] }).__downloads.length > count, before);
  return page.evaluate(async () => {
    const downloads = (window as unknown as { __downloads: Array<Promise<CapturedDownload>> }).__downloads;
    return (await downloads[downloads.length - 1]) ?? { name: '', text: '' };
  });
}

/** Selects the `kind` schedule and downloads it as CSV. */
export async function scheduleCsv(page: Page, kind: string): Promise<{ name: string; text: string }> {
  await buildingTab(page, 'quantities');
  await page.getByLabel('Schedule').selectOption(kind);
  return downloadText(page, () => page.getByRole('button', { name: 'Schedule CSV' }).click());
}

/** The backend's live document (`GET /live/snapshot` with the window's token): what File > Save would write. */
export async function liveDocument<T>(page: Page): Promise<T> {
  return page.evaluate(async () => {
    const token = window.localStorage.getItem('llull.apiToken') ?? '';
    const response = await fetch('/live/snapshot', { headers: { Authorization: `Bearer ${token}` } });
    return ((await response.json()) as { document: unknown }).document;
  }) as Promise<T>;
}

export const status = (page: Page): ReturnType<Page['getByTestId']> => page.getByTestId('building-last-summary');
