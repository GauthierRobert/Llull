import type { UiSession } from './session';

/**
 * Building panel controls: "Add element" tool forms, levels list, project information form,
 * equipment editor.
 * Fields keep their value between submissions (as for a human), so only changed ones are retyped.
 */

type FieldValues = Record<string, string>;

export class BuildingPanel {
  private tool = '';
  private typed: FieldValues = {};
  constructor(private readonly session: UiSession) {}

  /** The panel shows one workflow view at a time (Model, Check, Quantities, Deliver): open the one a control lives in. */
  private async open(view: 'model' | 'check' | 'quantities' | 'deliver'): Promise<void> {
    const tab = this.session.page.getByTestId(`building-tab-${view}`);
    if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  }

  /** Pick an "Add element" tool, set its fields (selects by value) and press its Add button. */
  async applyTool(toolId: string, fields: FieldValues, selects: FieldValues = {}): Promise<string> {
    const { page } = this.session;
    await this.open('model');
    if (this.tool !== toolId) {
      await page.getByTestId('building-tool-select').selectOption(toolId);
      this.tool = toolId;
      this.typed = {};
    }
    for (const [key, value] of Object.entries(selects)) {
      if (this.typed[key] === value) continue;
      await page.getByTestId(`tool-field-${key}`).selectOption(value);
      this.typed[key] = value;
    }
    for (const [key, value] of Object.entries(fields)) {
      if (this.typed[key] === value) continue;
      await page.getByTestId(`tool-field-${key}`).fill(value);
      this.typed[key] = value;
    }
    return this.session.acting(`tool ${toolId}`, () => page.getByTestId('tool-submit').click());
  }

  /** Equipment list: open a tag's editor, set the given fields (by key) and Save → update_equipment. */
  async editEquipment(mark: string, fields: FieldValues): Promise<string> {
    const { page } = this.session;
    await this.open('model');
    const row = page.getByRole('button', { name: `Edit equipment ${mark}`, exact: true });
    if ((await row.getAttribute('aria-pressed')) !== 'true') await row.click();
    // The element inspector shows the same editor for a selected equipment: use the section's.
    const section = page.getByTestId('building-equipment');
    for (const [key, value] of Object.entries(fields)) {
      await section.getByTestId(`equipment-edit-${key}`).fill(value);
    }
    return this.session.acting(`edit equipment ${mark}`, () => section.getByTestId('equipment-save').click());
  }
  async addLevel(name: string, height: number): Promise<string> {
    const { page } = this.session;
    await this.open('model');
    await page.getByLabel('New level name').fill(name);
    await page.getByLabel('New level height').fill(String(height));
    return this.session.acting(`add level ${name}`, () => page.getByRole('button', { name: 'Add level', exact: true }).click());
  }
  async setProjectInfo(info: Record<string, string>): Promise<string> {
    const { page } = this.session;
    await this.open('deliver');
    for (const [key, value] of Object.entries(info)) {
      await page.getByTestId(`project-${key}`).fill(value);
    }
    return this.session.acting('project information', () => page.getByRole('button', { name: 'Save project info' }).click());
  }

  /** Clash section: run the check and read its own result line. */
  async checkClashes(): Promise<string> {
    const { page } = this.session;
    await this.open('check');
    await page.getByTestId('clash-check').click();
    return (await page.getByTestId('clash-summary').textContent()) ?? '';
  }
}
