import type { Page } from '@playwright/test';

/** Opens a side panel of the running app the way a user does: its workspace in the header, then its button on the rail. */
export async function openPanel(page: Page, workspace: 'Design' | 'Analyze' | 'Building & site' | 'Make', panel: string): Promise<void> {
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: workspace, exact: true }).click();
  // The accessible name ends with the panel's item count when it has one ("Layers, 1").
  const tab = page.getByRole('tab', { name: new RegExp(`^${panel}(,|$)`) });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
}
