/** accessoryClashes keeps only the solids near an accessory and the pairs that include one: same result, same order as the full clash sweep filtered afterwards. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { elementBoxes, type OrientedBox } from '@aec/industrial/clash/clashBoxes';
import { accessoryClashes, externalClashes } from '@aec/industrial/clash/clashPlant';
import type { ExternalBody } from '@aec/industrial/clash/clashSources';
import { apply } from '../../../helpers/commandAssertions';

const box = (x: number, y: number, z: number, half: number): OrientedBox => ({
  center: [x, y, z],
  axes: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  half: [half, half, half],
});

const body = (id: string, group: string, at: [number, number, number], half: number, extra: Partial<ExternalBody> = {}): ExternalBody => ({
  id,
  kind: 'solid',
  box: box(at[0], at[1], at[2], half),
  group,
  connectedTo: [],
  ...extra,
});

function scene(): { doc: CadDocument; bodies: ExternalBody[] } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  for (let index = 0; index < 12; index++)
    doc = apply(doc, 'add_equipment', {
      name: `E${index}`,
      mark: `EQ-${index}`,
      location: [index * 1500, 0],
      size: [1000, 1000, 1000],
      weight: 1,
    });
  const bodies = [
    body('run-1/pipe-1', 'run-1', [1500, 0, 500], 200),
    body('run-1/op-1', 'run-1', [3000, 0, 500], 300, { accessoryOf: 'run-1/pipe-1' }),
    body('run-2/pipe-1', 'run-2', [3050, 100, 500], 150),
    body('run-3/pipe-1', 'run-3', [20000, 5000, 500], 150),
    body('run-3/env-1', 'run-3', [20000, 5000, 500], 250, { kind: 'envelope' }),
    body('run-4/op-1', 'run-4', [9000, 0, 500], 400, { accessoryOf: 'run-4/pipe-1' }),
    body('run-4/pipe-1', 'run-4', [9000, 0, 200], 100),
  ];
  return { doc, bodies };
}

describe('accessoryClashes', () => {
  it('equals the full sweep filtered to the accessory pairs, in the same order', () => {
    const { doc, bodies } = scene();
    const building = getBuilding(doc);
    const solids = Object.values(building.elements).flatMap((element) =>
      elementBoxes(doc, building, element).map((solid) => ({ elementId: element.id, box: solid })),
    );
    const accessories = new Set(bodies.filter((entry) => entry.accessoryOf !== undefined).map((entry) => entry.id));
    const reference = externalClashes(bodies, solids, 1).flatMap((clash) =>
      clash.kind !== 'clearance' && (accessories.has(clash.a) || accessories.has(clash.b)) ? [{ ...clash, kind: clash.kind }] : [],
    );
    expect(reference.length).toBeGreaterThan(2);
    expect(accessoryClashes(doc, bodies, 1)).toEqual(reference);
  });

  it('is empty without an accessory body', () => {
    const { doc, bodies } = scene();
    expect(
      accessoryClashes(
        doc,
        bodies.filter((entry) => entry.accessoryOf === undefined),
        1,
      ),
    ).toEqual([]);
  });
});
