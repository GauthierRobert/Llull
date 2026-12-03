/** accessoryClashes keeps only the solids near an accessory and the pairs that include one: same result, same order as the full clash sweep filtered afterwards. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { boxOverlap, elementBoxes, type OrientedBox } from '@aec/industrial/clash/clashBoxes';
import { solidIndex } from '@aec/industrial/clash/clashBroadPhase';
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

describe('externalClashes broad phase', () => {
  it('finds the same clashes as the all-pairs definition on a scattered scene (many solids per x column)', () => {
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const bodies = Array.from({ length: 40 }, (_, k) =>
      body(
        `b${k}`,
        `g${k}`,
        [random() * 3000, random() * 3000, random() * 500],
        80 + random() * 120,
        k % 7 === 0 ? { kind: 'envelope' } : {},
      ),
    );
    const solids = Array.from({ length: 400 }, (_, k) => ({
      elementId: `s${k}`,
      box: box(random() * 3000, random() * 3000, random() * 500, 60 + random() * 100),
    }));
    const found = externalClashes(bodies, solids, 1);
    expect(found.length).toBeGreaterThan(10);
    const expected = new Map<string, number>();
    const all = [
      ...bodies.map((entry) => ({ id: entry.id, group: entry.group, envelope: entry.kind === 'envelope', box: entry.box, external: true })),
      ...solids.map((entry) => ({ id: entry.elementId, group: entry.elementId, envelope: false, box: entry.box, external: false })),
    ];
    for (const first of all)
      for (const second of all) {
        if (first.id >= second.id || !(first.external || second.external)) continue;
        const depth = boxOverlap(first.box, second.box);
        if (depth > 1) expected.set(`${first.envelope || second.envelope ? 'insulation' : 'hard'}:${first.id}:${second.id}`, depth);
      }
    for (const key of [...expected.keys()]) {
      const [kind, a, b] = key.split(':') as [string, string, string];
      if (kind === 'insulation' && expected.has(`hard:${a}:${b}`)) expected.delete(key);
    }
    expect(new Map(found.map((clash) => [`${clash.kind}:${clash.a}:${clash.b}`, clash.depth]))).toEqual(expected);
  });

  it('uses a prebuilt index over the solids in input order and gets the same result', () => {
    const bodies = Array.from({ length: 10 }, (_, k) => body(`b${k}`, `g${k}`, [k * 300, k * 200, 100], 150));
    const solids = Array.from({ length: 200 }, (_, k) => ({
      elementId: `s${k}`,
      box: box((k % 20) * 150, Math.floor(k / 20) * 150, 100, 90),
    }));
    const own = externalClashes(bodies, solids, 1);
    expect(own.length).toBeGreaterThan(3);
    expect(externalClashes(bodies, solids, 1, undefined, undefined, solidIndex(solids.map((solid) => solid.box)))).toEqual(own);
  });
});
