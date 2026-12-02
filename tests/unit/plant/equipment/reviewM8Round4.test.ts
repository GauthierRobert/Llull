/** S3P-M8 round 4: derived-source probe under a lock and replay, frame offsets and units of designed ports, placement order, anchor bolt geometry and caps. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { pow } from '@lib/pow';
import {
  boltDemands,
  clipToConvex,
  edgeDistance,
  polygonArea,
  shearBreakoutN,
  steelStrengthMpa,
} from '@aec/systems/foundations/anchorMath';
import { getPlacement } from '@aec/systems/placement/model';
import { assemblyErrors } from '@aec/plant/equipment/validateAssembly';
import { routedPumpToVessel } from '../piping/rteFixtures';
import { foundedPumpDoc, pumpDoc, step, at } from './s3pFixtures';

const location = (doc: CadDocument, tag: string): number[] => {
  const element = Object.values(doc.building?.elements ?? {}).find((candidate) => candidate.mark === tag);
  if (element?.category !== 'equipment') throw new Error(`no ${tag}`);
  return [...element.location];
};
const BOLT = { diameterMm: 24, ultimateStrengthMpa: 400 };
const anchor = (doc: CadDocument, params: Record<string, unknown>): CommandResult =>
  execute(doc, 'check_anchor_bolts', { equipment: 'P-101', bolt: BOLT, embedmentMm: 300, concreteStrengthMpa: 30, ...params });

describe('derived source probe under a lock, and replay', () => {
  it('a locked derived body is still refused, and replaying the history gives the same document', () => {
    const doc = foundedPumpDoc();
    const locked = execute(doc, 'set_object_status', {
      objectIds: ['efnd-equipment-1/body'],
      state: 'in_review',
      reason: 'r',
      role: 'designer',
    }).document;
    const direct = execute(locked, 'delete_entities', { ids: ['efnd-equipment-1/body'] });
    expect(direct.error?.code).toBe('S3P_OBJECT_LOCKED');
    const made = execute(locked, 'add_equipment_from_shape', { tag: 'X-2', shape: 'efnd-equipment-1/body' });
    expect(made.error?.code).toBe('EQP_SHAPE_UNKNOWN');
    expect(made.document).toBe(locked);
    const replayed = execute(locked, 'replay_history', {});
    expect(replayed.rejected).toBeUndefined();
    expect(Object.keys(replayed.document.building?.elements ?? {})).toEqual(Object.keys(locked.building?.elements ?? {}));
  });
});

describe('designed equipment: offset design frame and units', () => {
  const design = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    tag: 'D-1',
    location: [0, 0],
    parts: [{ shape: 'box', position: [10000, 10000, 500], lengthMm: 1000, widthMm: 1000, heightMm: 1000 }],
    ports: [
      {
        mark: 'F1',
        discipline: 'foundation',
        position: [10000, 10000, 0],
        direction: [0, 0, -1],
        boltHoles: [
          [9600, 9600],
          [10400, 9600],
          [9600, 10400],
          [10400, 10400],
        ],
      },
      { mark: 'E1', discipline: 'cableway', position: [10500, 10000, 500], direction: [1, 0, 0] },
    ],
    ...extra,
  });

  it('boltHoles follow the frame offset: a block under the design 400 mm pattern, not a 11 m block', () => {
    const made = execute(createEmptyDocument(), 'add_designed_equipment', design());
    expect(made.rejected, made.summary).toBeUndefined();
    const founded = execute(made.document, 'add_equipment_foundation', { equipment: 'D-1', type: 'block', edgeMm: 100, heightMm: 400 });
    expect(at(founded.data, 'anchorSource')).toBe('port');
    expect(at(founded.data, 'anchorBolts')).toEqual([
      [-400, -400],
      [-400, 400],
      [400, -400],
      [400, 400],
    ]);
    // footprint 1000 -> half 500; the bolts reach 400; + edge 100
    expect(at(founded.data, 'blockMm')).toEqual([1200, 1200, 400]);
  });

  it('service port positions are mm: in a metre document E1 sits 0.5 m from the centre, not 500 m', () => {
    const metres = { ...createEmptyDocument(), units: 'm' as const };
    const made = execute(metres, 'add_designed_equipment', design());
    expect(made.rejected, made.summary).toBeUndefined();
    const ports = (execute(made.document, 'equipment_ports', {}).data as { ports: Record<string, { position: number[] }> }).ports;
    const position = ports['D-1:E1']?.position as number[];
    expect(position[0]).toBeCloseTo(0.5, 9);
    expect(position[1]).toBeCloseTo(0, 9);
    expect(position[2]).toBeCloseTo(0.5, 9);
    const founded = execute(made.document, 'add_equipment_foundation', { equipment: 'D-1', type: 'block', edgeMm: 100, heightMm: 400 });
    expect(at(founded.data, 'anchorBolts')).toEqual([
      [-400, -400],
      [-400, 400],
      [400, -400],
      [400, 400],
    ]);
  });
});

describe('placement settles in dependency order and drags attached runs', () => {
  const trio = (): CadDocument => {
    let doc = createEmptyDocument();
    for (const [mark, x] of [
      ['A-1', 0],
      ['B-1', 20000],
      ['C-1', 40000],
    ] as const)
      doc = step(doc, 'add_equipment', { name: mark, mark, location: [x, 0], size: [1000, 800, 900], weight: 100 });
    return doc;
  };

  it('a chain created in reverse order settles (C follows B follows A) and a re-pointed constraint takes its place', () => {
    let doc = trio();
    doc = step(doc, 'place_equipment_relative', { equipment: 'C-1', reference: { equipment: 'B-1' }, offsetMm: [0, 1000] });
    doc = step(doc, 'place_equipment_relative', { equipment: 'B-1', reference: { equipment: 'A-1' }, offsetMm: [3000, 0] });
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 50] });
    expect(location(moved, 'B-1')).toEqual([3100, 50]);
    expect(location(moved, 'C-1')).toEqual([3100, 1050]);
    // re-point B-1 at C-1's old neighbour: A-1 -> a new offset, then move A-1 again
    const repointed = step(moved, 'place_equipment_relative', { equipment: 'B-1', reference: { equipment: 'A-1' }, offsetMm: [0, 5000] });
    expect(getPlacement(repointed).constraintOrder).toEqual(['equipment-3', 'equipment-2']);
    const again = step(repointed, 'move_building_element', { elementIds: ['equipment-1'], delta: [10, 0] });
    expect(location(again, 'B-1')).toEqual([110, 5050]);
    expect(location(again, 'C-1')).toEqual([110, 6050]);
  });

  it('a pipe run on a nozzle of the constrained equipment stretches when its reference moves', () => {
    const scene = routedPumpToVessel();
    let doc = step(scene.doc, 'add_equipment', { name: 'Ref', mark: 'R-1', location: [0, 5000], size: [500, 500, 500], weight: 1 });
    // P-101 sits at [0, -300]: the constraint holds it there, so creating it moves nothing
    doc = step(doc, 'place_equipment_relative', { equipment: 'P-101', reference: { equipment: 'R-1' }, offsetMm: [0, -5300] });
    const bodies = (document: CadDocument): string =>
      JSON.stringify(Object.values(document.entities).filter((entity) => entity.id.startsWith(scene.runId)));
    const reference = Object.values(doc.building?.elements ?? {}).find((element) => element.mark === 'R-1')?.id as string;
    const moved = step(doc, 'move_building_element', { elementIds: [reference], delta: [0, 400] });
    expect(location(moved, 'P-101')).toEqual([0, 100]);
    expect(bodies(moved)).not.toBe(bodies(doc));
  });
});

describe('anchor bolt geometry and caps', () => {
  it('moment tension is taken about the bolt centroid (an off-centre pattern gives the same demand as a centred one)', () => {
    const centred = boltDemands(
      [
        [-150, -250],
        [-150, 250],
        [150, -250],
        [150, 250],
      ],
      { weightN: 0, upliftN: 0, horizontalN: 0, momentXNmm: 0, momentYNmm: 3e7 },
    );
    const offset = boltDemands(
      [
        [200, -250],
        [200, 250],
        [500, -250],
        [500, 250],
      ],
      { weightN: 0, upliftN: 0, horizontalN: 0, momentXNmm: 0, momentYNmm: 3e7 },
    );
    expect(offset.map((bolt) => bolt.tensionN)).toEqual(centred.map((bolt) => bolt.tensionN));
    expect(Math.max(...offset.map((bolt) => bolt.tensionN))).toBeCloseTo((3e7 * 150) / (4 * 150 * 150), 6);
  });

  it('the breakout area is clipped against the real concrete edges (convex clip, polygon area)', () => {
    const rect = [
      [-750, -450],
      [750, -450],
      [750, 450],
      [-750, 450],
    ] as const;
    const clipped = clipToConvex(
      [
        [-1000, -1000],
        [1000, -1000],
        [1000, 1000],
        [-1000, 1000],
      ],
      rect,
    );
    expect(polygonArea(clipped)).toBeCloseTo(1500 * 900, 6);
    expect(edgeDistance([500, 0], rect)).toBeCloseTo(250, 9);
    expect(edgeDistance([800, 0], rect)).toBeLessThan(0);
    const offset = execute(
      step(pumpDoc(), 'add_equipment_port', {
        equipment: 'P-101',
        mark: 'F1',
        discipline: 'foundation',
        location: { position: [0, 0, 0], direction: [0, 0, -1] },
        boltHoles: [
          [200, -250],
          [200, 250],
          [500, -250],
          [500, 250],
        ],
      }),
      'add_equipment_foundation',
      { equipment: 'P-101', type: 'block', edgeMm: 150, heightMm: 600 },
    );
    const result = anchor(offset.document, { loads: { momentYKnm: 20 } });
    // the block is 1500 x 900 about the origin (the 1200 x 600 footprint + 150): the bolts at x = 500 are 250 from its x edge, those at y = 250 are 200 from its y edge
    expect(at(result.data, 'capacities.edgeDistanceMm')).toBeCloseTo(200, 6);
  });

  it('octagon with bolts at 45 degrees: the edge is the distance to the octagon flat (flats / 2 - r), not to a square', () => {
    let doc = step(createEmptyDocument(), 'add_equipment', {
      name: 'V',
      mark: 'V-1',
      location: [0, 0],
      size: [1800, 1800, 3000],
      weight: 5000,
    });
    const r = 900 / Math.SQRT2;
    doc = step(doc, 'add_equipment_port', {
      equipment: 'V-1',
      mark: 'F1',
      discipline: 'foundation',
      location: { position: [0, 0, 0], direction: [0, 0, -1] },
      boltHoles: [
        [r, r],
        [-r, r],
        [-r, -r],
        [r, -r],
      ],
    });
    const founded = execute(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'octagon', edgeMm: 100, heightMm: 600 });
    const flats = Number(at(founded.data, 'blockMm[0]'));
    const result = execute(founded.document, 'check_anchor_bolts', {
      equipment: 'V-1',
      bolt: BOLT,
      embedmentMm: 300,
      concreteStrengthMpa: 30,
      loads: { horizontalKn: 40 },
    });
    const edge = Number(at(result.data, 'capacities.edgeDistanceMm'));
    // the flat whose normal points at the bolt is flats / 2 from the centre, the bolt circle radius is 900
    expect(edge).toBeCloseTo(flats / 2 - 900, 3);
    expect(edge).toBeLessThan(flats / 2 - r);
  });

  it('caps: futa <= 860 MPa, futa <= 1.9 fya, Vb <= 3.7 sqrt(fc) c1^1.5, steel shear x 0.80 on a grout pad', () => {
    expect(steelStrengthMpa(1200, undefined)).toBe(860);
    expect(steelStrengthMpa(800, 400)).toBe(760);
    expect(steelStrengthMpa(400, 400)).toBe(400);
    const capped = shearBreakoutN(60, 400, 200, 1e9, 30, 10_000);
    expect(capped).toBeCloseTo(3.7 * Math.sqrt(30) * pow(200, 1.5), 6);
    const uncapped = shearBreakoutN(10, 300, 200, 1e9, 30, 10_000);
    expect(uncapped).toBeLessThan(3.7 * Math.sqrt(30) * pow(200, 1.5));
    expect(shearBreakoutN(10, 300, 200, 1e9, 30, 150)).toBeCloseTo(uncapped * 0.5, 6);
    const plain = anchor(foundedPumpDoc(), { loads: { horizontalKn: 10 } });
    const strong = anchor(foundedPumpDoc(), { bolt: { diameterMm: 24, ultimateStrengthMpa: 1200 }, loads: { horizontalKn: 10 } });
    expect(at(strong.data, 'capacities.steelStrengthMpa')).toBe(860);
    const yielded = anchor(foundedPumpDoc(), { bolt: { diameterMm: 24, ultimateStrengthMpa: 800, yieldStrengthMpa: 400 } });
    expect(at(yielded.data, 'capacities.steelStrengthMpa')).toBe(760);
    const grouted = anchor(
      step(pumpDoc(), 'add_equipment_foundation', { equipment: 'P-101', type: 'block', edgeMm: 150, heightMm: 600, groutMm: 40 }),
      { loads: { horizontalKn: 10 } },
    );
    expect(Number(at(grouted.data, 'capacities.steelShearKn'))).toBeCloseTo(Number(at(plain.data, 'capacities.steelShearKn')) * 0.8, 2);
  });

  it('refuses an embedment deeper than the concrete; checks pry-out and side-face blowout', () => {
    expect(anchor(foundedPumpDoc(), { embedmentMm: 700 }).error?.code).toBe('EQF_PARAM_INVALID');
    // pry-out: hef >= 65 -> kcp 2 x group breakout; a huge shear breaks it
    const huge = anchor(foundedPumpDoc(), { embedmentMm: 100, loads: { horizontalKn: 5000 } });
    const codes = (at(huge.data, 'findings') as Array<{ code: string }>).map((finding) => finding.code);
    expect(codes).toContain('EQF_ANCHOR_PRYOUT');
    expect(Number(at(huge.data, 'capacities.pryoutKn'))).toBeGreaterThan(0);
    // side-face blowout: head area given and the bolts close to the edge (c1 = 225, hef 600 > 2.5 c1)
    const side = anchor(foundedPumpDoc(), { embedmentMm: 600, bolt: { ...BOLT, headBearingAreaMm2: 800 }, loads: { momentXKnm: 300 } });
    expect(Number(at(side.data, 'capacities.sideFaceBlowoutKn'))).toBeCloseTo(
      (((0.7 * 13 * 225 * Math.sqrt(800) * Math.sqrt(30) * (1 + 225 / 225)) / 4) * (1 + 1050 / (6 * 225))) / 2 / 1000,
      2,
    );
    const without = anchor(foundedPumpDoc(), { embedmentMm: 600 });
    expect(at(without.data, 'capacities.sideFaceBlowoutKn')).toBeNull();
    expect(JSON.stringify(at(without.data, 'approximations'))).toContain('side-face blowout');
  });
});

describe('check_foundations refused rows; validateAssembly mesh caps', () => {
  it('weightless rotating equipment and a degenerate foundation give refused rows, not silence', () => {
    let doc = step(pumpDoc(), 'add_equipment', { name: 'U', mark: 'U-1', location: [5000, 0], size: [1000, 500, 600] });
    doc = step(doc, 'add_equipment_foundation', { equipment: 'U-1', type: 'block', edgeMm: 100, heightMm: 300, rotating: true });
    const rows = (execute(doc, 'check_foundations', {}).data as { rows: Array<{ check: string; refusal?: { code: string } }> }).rows;
    expect(rows.find((row) => row.check === 'equipment mass ratio')?.refusal?.code).toBe('EQF_WEIGHT_UNKNOWN');
    const bad = JSON.parse(JSON.stringify(foundedPumpDoc())) as CadDocument;
    const record = bad.systems?.foundations?.foundations['equipment-1'];
    if (record !== undefined && bad.systems?.foundations !== undefined)
      (bad.systems.foundations.foundations as Record<string, unknown>)['equipment-1'] = { ...record, boltInsetMm: 400 };
    const degenerate = (execute(bad, 'check_foundations', {}).data as { rows: Array<{ check: string; refusal?: { code: string } }> }).rows;
    expect(degenerate.find((row) => row.check === 'equipment foundation')?.refusal?.code).toBe('EQF_DEGENERATE');
  });

  it('a stored assembly with too many mesh vertices or triangles over all parts is invalid', () => {
    const template = (mesh: unknown): Record<string, unknown> & { parts: unknown[] } => ({
      type: 'designed',
      rotating: false,
      defaulted: [],
      parameters: {},
      parts: [{ part: 'm', label: 'm', shape: 'mesh', center: [0, 0, 0], size: [1, 1, 1], mesh }],
    });
    const tooManyVertices = { positions: new Array(9 * 20000 + 3).fill(0), indices: [] };
    expect(assemblyErrors(template(tooManyVertices), 't').join()).toContain('positions must be');
    const triangles = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: new Array(3 * 20000).fill(0).map((_value, k) => k % 3) };
    const two = { ...template(triangles), parts: [template(triangles).parts[0], template(triangles).parts[0]] };
    expect(assemblyErrors(two, 't').join()).toContain('triangles together');
    expect(assemblyErrors(template(triangles), 't').join()).not.toContain('together');
  });
});
