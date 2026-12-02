/** S3P-M8 round 5: side-face corner and group factors, eccentricity of the net vertical force, the four moment senses, edge factors, placement cycles on load. */
import { describe, expect, it } from 'vitest';
import { pow } from '@lib/pow';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { boltDemands, edgePair, groupBreakoutN, shearBreakoutN, sideFaceCheck } from '@aec/systems/foundations/anchorMath';
import { placementErrors } from '@aec/systems/placement/validate';
import { foundedPumpDoc, placementDoc, pumpDoc, step, at } from './s3pFixtures';

const BOLT = { diameterMm: 24, ultimateStrengthMpa: 400 };
const anchor = (doc: CadDocument, params: Record<string, unknown>): CommandResult =>
  execute(doc, 'check_anchor_bolts', { equipment: 'P-101', bolt: BOLT, embedmentMm: 300, concreteStrengthMpa: 30, ...params });
const location = (doc: CadDocument, tag: string): number[] => {
  const element = Object.values(doc.building?.elements ?? {}).find((candidate) => candidate.mark === tag);
  if (element?.category !== 'equipment') throw new Error(`no ${tag}`);
  return [...element.location];
};

describe('side-face blowout (17.4.4)', () => {
  const outline = [
    [-750, -450],
    [750, -450],
    [750, 450],
    [-750, 450],
  ] as const;
  const nsb = 13 * 225 * Math.sqrt(800) * Math.sqrt(30);

  it('a corner bolt carries the factor (1 + ca2 / ca1) / 4: 158.6 kN, not 317.2 kN', () => {
    const one = sideFaceCheck([{ x: 525, y: 225, tensionN: 100_000 }], outline, 600, 800, 30);
    expect(one.capacityPerBoltN).toBeCloseTo(0.7 * nsb * 0.5, 6);
    expect((one.capacityPerBoltN as number) / 1000).toBeCloseTo(158.6, 1);
    expect(one.utilisation).toBeCloseTo(100_000 / (0.7 * nsb * 0.5), 9);
  });

  it('two bolts along one edge act as a group, Nsbg = (1 + s / 6 ca1) Nsb: 141.0 kN per bolt for the pump pair', () => {
    const pair = sideFaceCheck(
      [
        { x: -525, y: 225, tensionN: 100_000 },
        { x: 525, y: 225, tensionN: 100_000 },
      ],
      outline,
      600,
      800,
      30,
    );
    expect((pair.capacityPerBoltN as number) / 1000).toBeCloseTo(141.0, 1);
    expect(pair.utilisation).toBeCloseTo(200_000 / (0.7 * nsb * 0.5 * (1 + 1050 / 1350)), 9);
    // far apart (s >= 6 ca1) there is no group action
    const wide = sideFaceCheck(
      [
        { x: -5000, y: 225, tensionN: 1 },
        { x: 5000, y: 225, tensionN: 1 },
      ],
      [
        [-6000, -450],
        [6000, -450],
        [6000, 450],
        [-6000, 450],
      ],
      600,
      800,
      30,
    );
    expect(wide.capacityPerBoltN).toBeCloseTo(0.7 * nsb * 1, 6);
  });

  it('the command reports 140.98 kN for the pump and the moment about X; not applicable when hef <= 2.5 ca1', () => {
    const result = anchor(foundedPumpDoc(), { embedmentMm: 600, bolt: { ...BOLT, headBearingAreaMm2: 800 }, loads: { momentXKnm: 300 } });
    expect(Number(at(result.data, 'capacities.sideFaceBlowoutKn'))).toBeCloseTo(140.977, 2);
    expect(sideFaceCheck([{ x: 525, y: 225, tensionN: 1 }], outline, 500, 800, 30).capacityPerBoltN).toBeNull();
  });
});

describe('eccentricity of the net vertical force and the senses of the moments', () => {
  const bolts: Array<[number, number]> = [
    [200, -250],
    [200, 250],
    [500, -250],
    [500, 250],
  ];

  it('50 kN uplift on the off-centre pattern: statics give 36.9 kN at the near bolts, not 11.07 kN', () => {
    const weightN = 0.9 * 650 * 9.80665;
    const demands = boltDemands(bolts, { weightN, upliftN: 50_000, horizontalN: 0, momentXNmm: 0, momentYNmm: 0 });
    const net = 50_000 - weightN;
    const expected = net / 4 + (net * (0 - 350) * (200 - 350)) / (4 * 150 * 150);
    expect(demands[0]?.tensionN).toBeCloseTo(expected, 6);
    expect(expected / 1000).toBeCloseTo(36.9, 1);
    // the far bolts (x = 500) are relieved
    expect(demands[2]?.tensionN).toBeCloseTo(Math.max(0, net / 4 - (net * 350 * 150) / (4 * 150 * 150)), 6);
  });

  it('each sense of the moments is a load state: the breakout of the bolts actually in tension, not all four', () => {
    const result = anchor(foundedPumpDoc(), { loads: { momentYKnm: 60 } });
    const outline = [
      [-750, -450],
      [750, -450],
      [750, 450],
      [-750, 450],
    ] as const;
    const tension = Math.max(...(at(result.data, 'bolts') as Array<{ tensionKn: number }>).map((bolt) => bolt.tensionKn));
    const capacity =
      (0.7 *
        groupBreakoutN(
          [
            [525, -225],
            [525, 225],
          ],
          300,
          outline,
          30,
        )) /
      1000;
    expect(Number(at(result.data, 'utilisation.breakoutTension'))).toBeCloseTo((2 * tension) / capacity, 2);
  });
});

describe('edge factors', () => {
  it('psi_ed,N, AVc and psi_ed,V come from the nearest and the perpendicular edge', () => {
    const outline = [
      [-750, -450],
      [750, -450],
      [750, 450],
      [-750, 450],
    ] as const;
    expect(edgePair([525, 225], outline)).toEqual({ ca1: 225, ca2: 225 });
    expect(edgePair([0, 0], outline)).toEqual({ ca1: 450, ca2: 750 });
    // one bolt at the centre of a 400 x 400 block: projected area clipped to 400 x 400 (0.444 anchors), psi_ed,N = 0.7 + 0.3 x 200 / 300 = 0.9
    const small = [
      [-200, -200],
      [200, -200],
      [200, 200],
      [-200, 200],
    ] as const;
    expect(groupBreakoutN([[0, 0]], 200, small, 30)).toBeCloseTo((160_000 / 360_000) * 0.9 * 10 * Math.sqrt(30) * pow(200, 1.5), 6);
    const wide = shearBreakoutN(10, 300, 200, 1e9, 30, 10_000);
    const corner = shearBreakoutN(10, 300, 200, 100, 30, 10_000);
    // AVc ratio (100 + 300) / 600 = 2/3, psi = 0.7 + 0.3 x 100 / 300 = 0.8
    expect(corner / wide).toBeCloseTo((400 / 600) * 0.8, 9);
  });

  it('the base plate load is factored (1.4 D by default, plate.loadFactor overrides) and the notes say so', () => {
    let doc = step(pumpDoc(), 'add_vessel', {
      tag: 'V-1',
      location: [6000, 0],
      orientation: 'vertical',
      insideDiameter: 1000,
      tangentLength: 2000,
      heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
      shellThickness: 10,
      support: { type: 'legs', count: 4, height: 600, pitchDiameter: 1200, legWidth: 80 },
    });
    doc = step(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'block', edgeMm: 150, heightMm: 500 });
    const run = (plate: Record<string, unknown>): CommandResult =>
      execute(doc, 'check_anchor_bolts', {
        equipment: 'V-1',
        embedmentMm: 250,
        concreteStrengthMpa: 25,
        bolt: BOLT,
        plate: { yieldMpa: 250, ...plate },
      });
    const base = Number(at(run({}).data, 'basePlates[0].loadKn'));
    expect(Number(at(run({ loadFactor: 2.8 }).data, 'basePlates[0].loadKn'))).toBeCloseTo(base * 2, 2);
    expect(JSON.stringify(at(run({}).data, 'approximations'))).toContain('1.4 x weight');
  });
});

describe('placement cycles in a file', () => {
  const slice = (): Record<string, unknown> => JSON.parse(JSON.stringify(placementDoc().systems?.placement));

  it('placementErrors refuses a self reference and a two-cycle with the constraint path', () => {
    const raw = slice() as { constraints: Record<string, Record<string, unknown>>; constraintOrder: string[] };
    const selfRef = {
      ...raw,
      constraints: { 'equipment-2': { ...raw.constraints['equipment-2'], reference: { kind: 'equipment', equipmentId: 'equipment-2' } } },
    };
    expect(placementErrors(selfRef).join()).toContain('systems.placement.constraints.equipment-2.reference');
    const cycle = {
      ...raw,
      constraints: {
        ...raw.constraints,
        'equipment-1': {
          id: 'equipment-1',
          reference: { kind: 'equipment', equipmentId: 'equipment-2' },
          offsetMm: [1, 0],
          alongPortMm: 0,
        },
      },
      constraintOrder: ['equipment-2', 'equipment-1'],
    };
    const errors = placementErrors(cycle);
    expect(errors.filter((error) => error.includes('a cycle'))).toHaveLength(2);
    const portCycle = {
      ...raw,
      constraints: {
        'equipment-2': { ...raw.constraints['equipment-2'], reference: { kind: 'port', equipmentId: 'equipment-2', mark: 'N1' } },
      },
    };
    expect(placementErrors(portCycle).join()).toContain('a cycle');
    expect(placementErrors(raw)).toEqual([]);
  });

  it('a cyclic file is refused on load; a cycle that reaches reconcile is released, never iterated', () => {
    const doc = placementDoc();
    const saved = JSON.parse(serializeDocument(doc)) as { document: { systems: { placement: { constraints: Record<string, unknown> } } } };
    saved.document.systems.placement.constraints['equipment-2'] = {
      id: 'equipment-2',
      reference: { kind: 'equipment', equipmentId: 'equipment-2' },
      offsetMm: [3000, 0],
      alongPortMm: 0,
    };
    expect(() => deserializeDocument(JSON.stringify(saved))).toThrow();
    // built in memory, bypassing validation: the self reference is released at the next change and B-1 stays put
    const cyclic = {
      ...doc,
      systems: {
        ...doc.systems,
        placement: {
          ...doc.systems?.placement,
          constraints: {
            'equipment-2': {
              id: 'equipment-2',
              reference: { kind: 'equipment', equipmentId: 'equipment-2' },
              offsetMm: [3000, 0],
              alongPortMm: 0,
            },
          },
        },
      },
    } as CadDocument;
    const moved = execute(cyclic, 'move_building_element', { elementIds: ['equipment-2'], delta: [100, 0] });
    expect(moved.summary).toContain('its reference chain is a cycle');
    expect(location(moved.document, 'B-1')).toEqual([3100, 0]);
    expect(moved.document.systems?.placement?.constraintOrder).toEqual([]);
  });
});
