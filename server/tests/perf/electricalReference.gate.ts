/** PERF1 gate: update_from_electrical_reference over 8 000 cables and 8 000 instruments (budgets.ts `plant.electrical.reference_update_8k`). */
import { afterAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { BuildingElement } from '@aec/building/types';
import { getBuilding } from '@aec/building/model';
import { apply } from '../../../tests/helpers/commandAssertions';
import { expectWithinBudget, reportMeasurements } from './harness';

const CABLES = 8000;
const EQUIPMENT = 4000;

/** 4 000 equipment boxes, 8 000 cables between them, 8 000 instruments on cable ends, and reference rows that differ from every cable type / instrument loop. */
function scene(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  const building = getBuilding(doc);
  const levelId = building.levelOrder[0] as string;
  const elements: Record<string, BuildingElement> = { ...building.elements };
  const order = [...building.elementOrder];
  for (let index = 0; index < EQUIPMENT; index += 1) {
    const element = {
      id: `equipment-${index}`,
      mark: `E-${index}`,
      entityIds: [],
      category: 'equipment',
      levelId,
      name: `E ${index}`,
      location: [index * 3000, 0],
      angle: 0,
      size: [1000, 800, 1200],
      clearance: 300,
      weight: 1,
    } as BuildingElement;
    elements[element.id] = element;
    order.push(element.id);
  }
  const cables = Object.fromEntries(
    Array.from({ length: CABLES }, (_, index) => [
      `cable-${index}`,
      {
        id: `cable-${index}`,
        tag: `C-${index}`,
        odMm: 20,
        bendFactor: 8,
        segregation: 'lv_power',
        type: 'old',
        from: { equipment: `E-${index % EQUIPMENT}` },
        to: { equipment: `E-${(index + 1) % EQUIPMENT}` },
      },
    ]),
  );
  const instruments = Object.fromEntries(
    Array.from({ length: CABLES }, (_, index) => [
      `instrument-${index}`,
      {
        id: `instrument-${index}`,
        tag: `PT-${index}`,
        loop: 'old',
        equipmentId: `equipment-${index % EQUIPMENT}`,
        cableId: `cable-${index}`,
        side: 'from',
      },
    ]),
  );
  const electrical = {
    version: 1,
    specs: {},
    specOrder: [],
    runs: {},
    runOrder: [],
    cables,
    cableOrder: Object.keys(cables),
    paths: {},
    converted: {},
    instruments,
    instrumentOrder: Object.keys(instruments),
  };
  return {
    ...doc,
    systems: { ...doc.systems, electrical },
    building: { ...building, elements, elementOrder: order },
  } as unknown as CadDocument;
}

const csv = (header: string, rows: (index: number) => string): string =>
  [header, ...Array.from({ length: CABLES }, (_, index) => rows(index))].join('\n');

afterAll(() => {
  console.warn(reportMeasurements());
});

describe('electrical reference update performance budget (PERF1)', () => {
  it('plant.electrical.reference_update_8k: import, correlate and update 8 000 cables and 8 000 instruments', () => {
    let doc = scene();
    doc = apply(doc, 'import_electrical_reference', {
      kind: 'cables',
      csv: csv('tag,type,to', (index) => `C-${index},XLPE,E-${(index + 2) % EQUIPMENT}`),
    });
    doc = apply(doc, 'import_electrical_reference', { kind: 'instruments', csv: csv('tag,loop', (index) => `PT-${index},L-${index}`) });
    const started = performance.now();
    const cables = execute(doc, 'update_from_electrical_reference', { kind: 'cables', fields: ['type', 'to'] });
    const instruments = execute(doc, 'update_from_electrical_reference', { kind: 'instruments', fields: ['loop'] });
    const elapsed = performance.now() - started;
    expect((cables.data as { applied: unknown[] }).applied).toHaveLength(CABLES);
    expect((instruments.data as { applied: unknown[] }).applied).toHaveLength(CABLES);
    expectWithinBudget('plant.electrical.reference_update_8k', elapsed);
  });
});
