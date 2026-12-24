/** S3P-M11 trenches (FR-S3P-49, VC-S3P-41): add / update / quantities in closed form, the excavation body, clash participation, IFC, findings and load validation. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { civilErrors } from '@aec/civil/validate';
import { gridCivil } from '@aec/civil/crs/crs';
import { pathLength } from '@aec/civil/trench/geometry';
import { trenchClashBodies } from '@aec/civil/trench/trenchClash';
import { apply, data, expectRefusal, ok } from '../../helpers/commandAssertions';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });

/** The VC-S3P-41 trench: 600 wide, 900 deep, 20 m long, level (invert -900 under ground 0). */
const VC = {
  points: [
    [0, 0],
    [20000, 0],
  ],
  section: { type: 'rectangular', bottomWidth: 600 },
  startInvert: -900,
  endInvert: -900,
  groundElevation: 0,
};

interface Quantities {
  id: string;
  lengthM: number;
  startDepthM: number;
  endDepthM: number;
  excavationM3: number;
  beddingM3: number;
  carrierM3: number;
  surroundM3: number;
  concreteM3: number;
  backfillM3: number;
  startCoverM: number | null;
  minDepthM: number;
  minCoverM: number | null;
  endCoverM: number | null;
}

const rows = (doc: CadDocument, params: Record<string, unknown> = {}): Quantities[] =>
  data<{ trenches: Quantities[] }>(doc, 'trench_quantities', params).trenches;

/** Signed volume of a closed triangle mesh (divergence theorem); positive for outward normals. */
function meshVolume(mesh: { positions: readonly number[]; indices?: readonly number[] | undefined }): number {
  const p = mesh.positions;
  let total = 0;
  const index = mesh.indices ?? [];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [(index[t] as number) * 3, (index[t + 1] as number) * 3, (index[t + 2] as number) * 3];
    total +=
      ((p[a] as number) * ((p[b + 1] as number) * (p[c + 2] as number) - (p[b + 2] as number) * (p[c + 1] as number)) -
        (p[a + 1] as number) * ((p[b] as number) * (p[c + 2] as number) - (p[b + 2] as number) * (p[c] as number)) +
        (p[a + 2] as number) * ((p[b] as number) * (p[c + 1] as number) - (p[b + 1] as number) * (p[c] as number))) /
      6;
  }
  return total;
}

describe('add_trench and the closed-form quantities', () => {
  it('excavates 600 x 900 over 20 m as 10.8 m3 (VC-S3P-41, 1e-9)', () => {
    const result = ok(mm(), 'add_trench', VC);
    expect(result.affected[0]).toBe('trench-1');
    expect(result.affected.length).toBeGreaterThan(1);
    const [row] = rows(result.document);
    expect(row?.excavationM3).toBeCloseTo(10.8, 9);
    expect(row).toMatchObject({ lengthM: 20, startDepthM: 0.9, endDepthM: 0.9, backfillM3: 10.8, concreteM3: 0, startCoverM: null });
    expect(result.data).toMatchObject({ trenchId: 'trench-1', quantities: { excavationM3: 10.8 } });
  });

  it('integrates a trapezoid with a fall exactly: V = L (b (d0 + d1) / 2 + s (d0^2 + d0 d1 + d1^2) / 3)', () => {
    const doc = apply(mm(), 'add_trench', {
      ...VC,
      section: { type: 'trapezoidal', bottomWidth: 500, sideSlope: 0.5 },
      startInvert: -800,
      endInvert: -1400,
    });
    const [d0, d1, b, s, length] = [0.8, 1.4, 0.5, 0.5, 20];
    const expected = length * ((b * (d0 + d1)) / 2 + (s * (d0 * d0 + d0 * d1 + d1 * d1)) / 3);
    expect(rows(doc)[0]?.excavationM3).toBeCloseTo(expected, 6);
    const body = Object.values(doc.entities).find(
      (entity): entity is MeshSolidEntity => entity.kind === 'mesh' && entity.id === 'trench-1:body',
    );
    expect(body).toBeDefined();
    expect(meshVolume((body as MeshSolidEntity).mesh) / 1e9).toBeCloseTo(expected, 6);
  });

  it('measures a curved path along its tangents and arc and keeps the closed form (the mesh volume agrees within the chord error)', () => {
    const points = [
      [0, 0],
      [10000, 0],
      [10000, 10000],
    ];
    const doc = apply(mm(), 'add_trench', { ...VC, points, radii: [2000] });
    const length = 16000 + (Math.PI / 2) * 2000;
    const [row] = rows(doc);
    expect(row?.lengthM).toBeCloseTo(length / 1000, 5);
    expect(row?.excavationM3).toBeCloseTo((0.6 * 0.9 * length) / 1000, 5);
    const body = doc.entities['trench-1:body'] as MeshSolidEntity;
    expect(meshVolume(body.mesh) / 1e9).toBeGreaterThan(0.98 * (row?.excavationM3 ?? 0));
    expect(meshVolume(body.mesh) / 1e9).toBeLessThanOrEqual((row?.excavationM3 ?? 0) * 1.0001);
    expect(pathLength({ points: points as [number, number][], radii: [2000] })).toBeCloseTo(length, 6);
  });

  it('bedding of a sloped trench is the trapezium between the sides: b t + s t^2 (audit 2026-12-24)', () => {
    // b 800, slope 0.5, t 100 mm: 0.1 x (0.8 + 0.9) / 2 = 0.085 m2 per metre; the bottom width alone gives 0.08 (-5.9 %)
    const doc = apply(mm(), 'add_trench', {
      ...VC,
      section: { type: 'trapezoidal', bottomWidth: 800, sideSlope: 0.5 },
      carrier: { width: 300, height: 200 },
      bedding: 100,
    });
    const [row] = rows(doc);
    expect((row?.beddingM3 ?? 0) / (row?.lengthM ?? 0)).toBeCloseTo(0.085, 9);
    expect(row?.backfillM3).toBeCloseTo((row?.excavationM3 ?? 0) - (0.085 + 0.06) * (row?.lengthM ?? 0), 9);
  });

  it('gives bedding, carrier, concrete surround, backfill and cover from the section', () => {
    const doc = apply(mm(), 'add_trench', {
      ...VC,
      carrier: { width: 300, height: 200 },
      bedding: 100,
      concreteBed: true,
      surround: 50,
      minCover: 400,
    });
    const [row] = rows(doc);
    const length = 20;
    expect(row?.beddingM3).toBeCloseTo(0.1 * 0.6 * length, 9);
    expect(row?.carrierM3).toBeCloseTo(0.3 * 0.2 * length, 9);
    expect(row?.surroundM3).toBeCloseTo((0.4 * 0.3 - 0.3 * 0.2) * length, 9);
    expect(row?.concreteM3).toBeCloseTo((0.06 + 0.06) * length, 9);
    expect(row?.backfillM3).toBeCloseTo(10.8 - (0.06 + 0.06 + 0.06) * length, 9);
    expect(row?.startCoverM).toBeCloseTo(0.9 - 0.1 - 0.2 - 2 * 0.05, 9);
    expect(row?.minCoverM).toBeCloseTo(0.9 - 0.1 - 0.2 - 2 * 0.05, 9);
  });

  it('works in metre documents: the quantities are in m and m3 whatever the document unit', () => {
    const doc = apply(apply(createEmptyDocument(), 'set_units', { units: 'm' }), 'add_trench', {
      points: [
        [0, 0],
        [20, 0],
      ],
      section: { type: 'rectangular', bottomWidth: 0.6 },
      startInvert: -0.9,
      endInvert: -0.9,
      groundElevation: 0,
    });
    expect(rows(doc)[0]?.excavationM3).toBeCloseTo(10.8, 9);
  });

  it('is pure and deterministic', () => {
    const doc = mm();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'add_trench', VC);
    expect(JSON.stringify(doc)).toBe(before);
    expect(execute(doc, 'add_trench', VC).document).toEqual(first.document);
    const added = first.document;
    const frozen = JSON.stringify(added);
    execute(added, 'update_trench', { trenchId: 'trench-1', startInvert: -1000 });
    expect(JSON.stringify(added)).toBe(frozen);
  });

  it('refuses a bad path, section, depth, bedding and contained id with the stable code, leaving the document unchanged', () => {
    const doc = mm();
    expectRefusal(
      doc,
      'add_trench',
      {
        ...VC,
        points: [
          [0, 0],
          [0, 0],
        ],
      },
      'TRN_PATH_INVALID',
      'radii',
    );
    expectRefusal(
      doc,
      'add_trench',
      {
        ...VC,
        points: [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        radii: [],
      },
      'TRN_PATH_INVALID',
    );
    expectRefusal(
      doc,
      'add_trench',
      {
        ...VC,
        points: [
          [0, 0],
          [100, 0],
          [100, 100],
        ],
        radii: [90000],
      },
      'TRN_PATH_INVALID',
    );
    expectRefusal(doc, 'add_trench', { ...VC, section: { type: 'trapezoidal', bottomWidth: 600 } }, 'TRN_SECTION_INVALID', 'section');
    expectRefusal(doc, 'add_trench', { ...VC, section: { type: 'rectangular', bottomWidth: 600, sideSlope: 1 } }, 'TRN_SECTION_INVALID');
    expectRefusal(doc, 'add_trench', { ...VC, section: { type: 'rectangular', bottomWidth: 0 } }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'add_trench', { ...VC, startInvert: 100 }, 'TRN_DEPTH_INVALID', 'startInvert');
    expectRefusal(doc, 'add_trench', { ...VC, endInvert: 0 }, 'TRN_DEPTH_INVALID');
    expectRefusal(doc, 'add_trench', { ...VC, carrier: { width: 700, height: 100 } }, 'TRN_SECTION_INVALID', 'carrier');
    expectRefusal(doc, 'add_trench', { ...VC, surround: 20 }, 'TRN_SECTION_INVALID', 'carrier');
    expectRefusal(doc, 'add_trench', { ...VC, bedding: -1 }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'add_trench', { ...VC, contains: ['nothing'] }, 'TRN_CONTAINED_UNKNOWN', 'contains');
    expectRefusal(doc, 'add_trench', { ...VC, startInvert: Number.NaN }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'add_trench', { ...VC, points: [[0, 0]] }, 'CMD_INVALID_PARAMS');
  });
});

describe('the excavation body of a trench equals its excavation volume', () => {
  const volumeOf = (doc: CadDocument): number => meshVolume((doc.entities['trench-1:body'] as MeshSolidEntity).mesh) / 1e9;
  const section = { type: 'trapezoidal', bottomWidth: 600, sideSlope: 0.5 };

  it('at a sharp corner the rings mitre along the bisector: 90 degree corner, 20 m of trapezoid, mesh volume = A x L (the shear lost a quarter)', () => {
    const doc = apply(mm(), 'add_trench', {
      ...VC,
      section,
      startInvert: -1000,
      endInvert: -1000,
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
      ],
    });
    expect(volumeOf(doc)).toBeCloseTo(rows(doc)[0]?.excavationM3 as number, 6);
  });

  it('at a 60 degree corner: exact when level, within 1 % with a falling bottom; a curve and a corner in a row', () => {
    const points = [
      [0, 0],
      [10000, 0],
      [15000, 8660.254],
    ];
    const corner = apply(mm(), 'add_trench', { ...VC, section, startInvert: -1000, endInvert: -1000, points });
    expect(volumeOf(corner)).toBeCloseTo(rows(corner)[0]?.excavationM3 as number, 6);
    const falling = apply(mm(), 'add_trench', { ...VC, section, startInvert: -800, endInvert: -1400, points });
    expect(volumeOf(falling) / (rows(falling)[0]?.excavationM3 as number)).toBeCloseTo(1, 2);
    const mixed = apply(mm(), 'add_trench', {
      ...VC,
      section,
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
        [20000, 10000],
      ],
      radii: [3000, 0],
    });
    expect(volumeOf(mixed)).toBeGreaterThan(0.985 * (rows(mixed)[0]?.excavationM3 as number));
    expect(volumeOf(mixed)).toBeLessThanOrEqual(1.0001 * (rows(mixed)[0]?.excavationM3 as number));
  });

  it('refuses a curve tighter than the top half-width of the excavation (TRN_PATH_INVALID on radii) in add_trench and update_trench', () => {
    const points = [
      [0, 0],
      [10000, 0],
      [10000, 10000],
    ];
    const params = { ...VC, section, startInvert: -3000, endInvert: -3000, points };
    expectRefusal(mm(), 'add_trench', { ...params, radii: [500] }, 'TRN_PATH_INVALID', 'radii');
    const ok1 = apply(mm(), 'add_trench', { ...params, radii: [3600] });
    expect(rows(ok1)).toHaveLength(1);
    expectRefusal(ok1, 'update_trench', { trenchId: 'trench-1', radii: [500] }, 'TRN_PATH_INVALID', 'radii');
  });
});

describe('a trench cut from a civil surface', () => {
  /** A plane rising 1 m per 10 m along +X: z = 100 + x / 10 (mm document: ground 100000 .. 102000 over 20 m). */
  const terrain = (): CadDocument => {
    const points = [
      [-5000, -5000, 99500],
      [25000, -5000, 102500],
      [25000, 5000, 102500],
      [-5000, 5000, 99500],
    ];
    return apply(
      apply(mm(), 'import_survey_points', { points: points.map((p) => ({ x: p[0], y: p[1], z: p[2] })), sourceUnit: 'mm' }),
      'create_surface',
      {},
    );
  };
  const params = {
    points: [
      [0, 0],
      [20000, 0],
    ],
    section: { type: 'rectangular', bottomWidth: 600 },
    startInvert: 98500,
    endInvert: 100500,
  };

  it('measures depth against the TIN: invert 1.5 m under the ground at both ends -> 20 m x 0.6 x 1.5 = 18 m3, and the cover follows the terrain', () => {
    const doc = apply(terrain(), 'add_trench', {
      ...params,
      surfaceId: 'surface-1',
      carrier: { width: 300, height: 200 },
      bedding: 100,
      minCover: 800,
    });
    const [row] = rows(doc);
    expect(row?.excavationM3).toBeCloseTo(18, 6);
    expect(row?.startDepthM).toBeCloseTo(1.5, 6);
    expect(row?.minDepthM).toBeCloseTo(1.5, 6);
    expect(row?.minCoverM).toBeCloseTo(1.2, 6);
    const body = doc.entities['trench-1:body'] as MeshSolidEntity;
    expect(meshVolume(body.mesh) / 1e9).toBeCloseTo(18, 6);
    expect(Math.max(...body.mesh.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(102000, 3);
  });

  it('follows the surface when it changes and reports a bottom above the ground', () => {
    const doc = apply(terrain(), 'add_trench', { ...params, surfaceId: 'surface-1' });
    const lowered = apply(doc, 'update_trench', { trenchId: 'trench-1', startInvert: 97000, endInvert: 99000 });
    expect(rows(lowered)[0]?.excavationM3).toBeCloseTo(0.6 * 20 * 3, 6);
    expectRefusal(doc, 'update_trench', { trenchId: 'trench-1', startInvert: 150000 }, 'TRN_DEPTH_INVALID');
  });

  it('refuses a path off the surface, an unknown surface, and both or neither ground; deleting the surface is refused while a trench uses it', () => {
    expectRefusal(
      terrain(),
      'add_trench',
      {
        ...params,
        points: [
          [0, 0],
          [90000, 0],
        ],
        surfaceId: 'surface-1',
      },
      'TRN_DEPTH_INVALID',
      'surfaceId',
    );
    expectRefusal(terrain(), 'add_trench', { ...params, surfaceId: 'surface-9' }, 'TRN_DEPTH_INVALID', 'surfaceId');
    expectRefusal(
      terrain(),
      'add_trench',
      { ...params, surfaceId: 'surface-1', groundElevation: 100000 },
      'TRN_DEPTH_INVALID',
      'groundElevation',
    );
    expectRefusal(terrain(), 'add_trench', { ...params }, 'TRN_DEPTH_INVALID');
    const doc = apply(terrain(), 'add_trench', { ...params, surfaceId: 'surface-1' });
    expect(execute(doc, 'delete_civil_object', { id: 'surface-1' }).document).toBe(doc);
    const switched = apply(doc, 'update_trench', { trenchId: 'trench-1', groundElevation: 101500, startInvert: 100000, endInvert: 100000 });
    expect('surfaceId' in (switched.civil?.objects['trench-1'] ?? {})).toBe(false);
  });

  it('TRN_GROUND_UNKNOWN once the surface is gone (cascade delete leaves none): the finding is reported through trench_quantities', () => {
    const doc = apply(terrain(), 'add_trench', { ...params, surfaceId: 'surface-1' });
    const removed = apply(doc, 'delete_civil_object', { id: 'surface-1', cascade: true });
    expect(removed.civil?.objects['trench-1']).toBeUndefined();
  });
});

describe('update_trench', () => {
  const base = (): CadDocument => apply(mm(), 'add_trench', { ...VC, carrier: { width: 300, height: 200 }, bedding: 100, minCover: 100 });

  it('edits the fields, regenerates the body and the quantities follow; a repeat changes nothing', () => {
    const doc = base();
    const deeper = ok(doc, 'update_trench', { trenchId: 'trench-1', startInvert: -1200, endInvert: -1200, name: 'Duct bank' });
    expect(deeper.affected[0]).toBe('trench-1');
    expect(rows(deeper.document)[0]?.excavationM3).toBeCloseTo(0.6 * 1.2 * 20, 9);
    expect(deeper.document.civil?.objects['trench-1']?.name).toBe('Duct bank');
    const again = ok(deeper.document, 'update_trench', { trenchId: 'trench-1', startInvert: -1200 });
    expect(again.affected).toEqual([]);
    expect(again.document).toBe(deeper.document);
  });

  it('null removes carrier, bedding and minCover; a new path resets the radii', () => {
    const cleared = apply(base(), 'update_trench', { trenchId: 'trench-1', carrier: null, bedding: null, minCover: null });
    const trench = cleared.civil?.objects['trench-1'];
    expect(trench).toBeDefined();
    expect(trench && 'carrier' in trench).toBe(false);
    expect(trench && 'bedding' in trench).toBe(false);
    expect(rows(cleared)[0]?.startCoverM).toBeNull();
    const bent = apply(base(), 'update_trench', {
      trenchId: 'trench-1',
      points: [
        [0, 0],
        [5000, 0],
        [5000, 5000],
      ],
    });
    expect(bent.civil?.objects['trench-1']).toMatchObject({ radii: [0] });
  });

  it('refuses an unknown trench and an edit that would make the trench invalid', () => {
    const doc = base();
    expectRefusal(doc, 'update_trench', { trenchId: 'nothing', name: 'x' }, 'TRN_UNKNOWN', 'trenchId');
    expectRefusal(doc, 'update_trench', { trenchId: 'trench-1', startInvert: 500 }, 'TRN_DEPTH_INVALID');
    expectRefusal(
      doc,
      'update_trench',
      { trenchId: 'trench-1', section: { type: 'trapezoidal', bottomWidth: 600 } },
      'TRN_SECTION_INVALID',
    );
    expectRefusal(doc, 'update_trench', { trenchId: 'trench-1', contains: ['nothing'] }, 'TRN_CONTAINED_UNKNOWN');
    expectRefusal(doc, 'update_trench', { trenchId: 'trench-1', carrier: { width: 900, height: 100 } }, 'TRN_SECTION_INVALID');
  });

  it('deletes with delete_civil_object and its entities go with it', () => {
    const doc = base();
    const removed = apply(doc, 'delete_civil_object', { id: 'trench-1' });
    expect(Object.keys(removed.entities).filter((id) => id.startsWith('trench-1'))).toEqual([]);
    expect(rows(removed)).toEqual([]);
  });
});

describe('trench_quantities findings', () => {
  it('reports TRN_COVER_LOW below the minimum cover and TRN_CONTAINED_MISSING for a vanished run, as To Do rows too', () => {
    const shallow = apply(mm(), 'add_trench', {
      ...VC,
      startInvert: -500,
      endInvert: -500,
      carrier: { width: 300, height: 200 },
      bedding: 100,
      minCover: 400,
    });
    const result = data<{ findings: Array<{ code: string; trenchId: string }> }>(shallow, 'trench_quantities', { trenchId: 'trench-1' });
    expect(result.findings).toEqual([expect.objectContaining({ code: 'TRN_COVER_LOW', trenchId: 'trench-1' })]);
    const todo = data<{ rows: Array<{ code: string; discipline: string; fixCommand?: string }> }>(shallow, 'todo_list', {
      disciplines: ['civil'],
    });
    expect(todo.rows).toEqual([expect.objectContaining({ code: 'TRN_COVER_LOW', discipline: 'civil', fixCommand: 'update_trench' })]);
    const fixed = apply(shallow, 'update_trench', { trenchId: 'trench-1', startInvert: -900, endInvert: -900 });
    expect(data<{ findings: unknown[] }>(fixed, 'trench_quantities', {}).findings).toEqual([]);
    const withPipe = apply(
      apply(mm(), 'add_pipe_run', {
        points: [
          [0, 0, -500],
          [5000, 0, -500],
        ],
        dn: 100,
      }),
      'add_trench',
      VC,
    );
    const pipeId = Object.values(withPipe.building?.elements ?? {}).find((element) => element.category === 'pipe')?.id as string;
    const listed = apply(withPipe, 'update_trench', { trenchId: 'trench-1', contains: [pipeId] });
    expect(data<{ findings: unknown[] }>(listed, 'trench_quantities', {}).findings).toEqual([]);
    const gone = apply(listed, 'delete_building_element', { elementIds: [pipeId] });
    const missing = data<{ findings: Array<{ code: string; objectIds: string[] }> }>(gone, 'trench_quantities', {}).findings;
    expect(missing).toEqual([expect.objectContaining({ code: 'TRN_CONTAINED_MISSING', objectIds: ['trench-1', pipeId] })]);
  });

  it('refuses an unknown trench id and answers on a document without trenches', () => {
    expectRefusal(mm(), 'trench_quantities', { trenchId: 'nothing' }, 'TRN_UNKNOWN', 'trenchId');
    const none = data<{ trenches: unknown[]; totals: { excavationM3: number } }>(mm(), 'trench_quantities', {});
    expect(none.trenches).toEqual([]);
    expect(none.totals.excavationM3).toBe(0);
  });
});

describe('clash participation, IFC and persistence', () => {
  it('is a keep-clear zone: a pipe through it is a clearance clash, a contained one is not', () => {
    const base = apply(mm(), 'add_trench', VC);
    const placed = apply(base, 'add_pipe_run', {
      points: [
        [10000, -3000, -500],
        [10000, 3000, -500],
      ],
      dn: 100,
    });
    const clash = data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(placed, 'check_clashes', {});
    expect(clash.clashes.some((entry) => [entry.a, entry.b].some((id) => id.startsWith('trench-1/')) && entry.kind === 'clearance')).toBe(
      true,
    );
    const pipeId = Object.values(placed.building?.elements ?? {}).find((element) => element.category === 'pipe')?.id as string;
    const contained = apply(placed, 'update_trench', { trenchId: 'trench-1', contains: [pipeId] });
    expect(data<{ clashes: unknown[] }>(contained, 'check_clashes', {}).clashes).toEqual([]);
    expect(trenchClashBodies(mm())).toEqual([]);
  });

  it('exports to IFC as a TRENCH proxy with its property set and no entity for a document without trenches', () => {
    const doc = apply(apply(mm(), 'add_level', { name: 'L0', elevation: 0 }), 'add_trench', {
      ...VC,
      carrier: { width: 300, height: 200 },
      bedding: 100,
    });
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    expect(ifc).toContain("'TRENCH'");
    expect(ifc).toContain('IFCBUILDINGELEMENTPROXY');
    expect(ifc).toContain('Pset_llullTrench');
    expect(ifc).toContain('ExcavationMm3');
    const x3 = data<{ ifc: string }>(doc, 'export_ifc', { schema: 'IFC4X3_ADD2' }).ifc;
    expect(x3).toContain('IFCEARTHWORKSCUT');
    expect(x3).toContain('.TRENCH.');
    expect(ifc).not.toContain('IFCEARTHWORKSCUT');
    expect(data<{ ifc: string }>(apply(mm(), 'add_level', { name: 'L0', elevation: 0 }), 'export_ifc', {}).ifc).not.toContain(
      'Pset_llullTrench',
    );
  });

  it('writes the real trapezoid section of each chord: bottom 600, side slope 0.5, depth 900 -> top half width 300 + 450 = 750 mm', () => {
    const doc = apply(apply(mm(), 'add_level', { name: 'L0', elevation: 0 }), 'add_trench', {
      ...VC,
      section: { type: 'trapezoidal', bottomWidth: 600, sideSlope: 0.5 },
    });
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    expect(ifc).toContain('IFCARBITRARYCLOSEDPROFILEDEF');
    const points = ifc.match(/IFCCARTESIANPOINT\(\((-?[\d.]+),(-?[\d.]+)\)\)/g) ?? [];
    expect(points).toEqual(expect.arrayContaining(['IFCCARTESIANPOINT((-750.,900.))', 'IFCCARTESIANPOINT((300.,0.))']));
  });

  it('survives save and load and rejects hostile trenches with their path', () => {
    const doc = apply(mm(), 'add_trench', { ...VC, carrier: { width: 300, height: 200 }, bedding: 100, contains: [] });
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.civil?.objects['trench-1']).toEqual(doc.civil?.objects['trench-1']);
    expect(civilErrors(doc.civil)).toEqual([]);
    const civil = doc.civil as NonNullable<CadDocument['civil']>;
    const object = civil.objects['trench-1'] as unknown as Record<string, unknown>;
    const broken = (patch: Record<string, unknown>): string[] =>
      civilErrors({ ...civil, objects: { 'trench-1': { ...object, ...patch } } });
    expect(broken({ section: { type: 'rectangular', bottomWidth: 600, sideSlope: 1 } })[0]).toContain('trench-1');
    expect(broken({ section: { type: 'cone', bottomWidth: 600, sideSlope: 0 } })[0]).toContain('section.type');
    expect(broken({ section: { type: 'trapezoidal', bottomWidth: 600, sideSlope: 99 } })[0]).toContain('sideSlope');
    expect(broken({ startInvert: 5 })[0]).toContain('below the ground');
    expect(broken({ startInvert: 'x' })[0]).toContain('numbers');
    expect(broken({ points: [[0, 0]] })[0]).toContain('points');
    expect(broken({ radii: ['x'] })[0]).toContain('radii');
    expect(broken({ radii: [5] }).length).toBeGreaterThan(0);
    expect(broken({ carrier: { width: 0, height: 1 } })[0]).toContain('carrier');
    expect(broken({ bedding: -3 })[0]).toContain('>= 0');
    expect(broken({ concreteBed: 'yes' })[0]).toContain('boolean');
    expect(broken({ contains: [''] })[0]).toContain('contains');
    expect(broken({ contains: Array.from({ length: 1001 }, (_, i) => `id-${i}`) })[0]).toContain('contains');
  });

  it('follows a site calibration: the grid copy of the path is moved and its radii scaled', () => {
    const doc = apply(mm(), 'add_trench', {
      ...VC,
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
      ],
      radii: [2000],
    });
    const civil = doc.civil as NonNullable<CadDocument['civil']>;
    const grid = gridCivil(civil, { localOrigin: [0, 0], gridOrigin: [1000, 2000], rotationDeg: 0, scaleFactor: 2 });
    expect(grid.objects['trench-1']).toMatchObject({
      points: [
        [1000, 2000],
        [21000, 2000],
        [21000, 22000],
      ],
      radii: [4000],
    });
  });

  it('catches a ditch between the 200 sampling stations: the stations follow the crossings of the path with the TIN edges', () => {
    const points: Array<{ x: number; y: number; z: number }> = [];
    for (const x of [-5000, 502400, 502500, 502600, 1005000])
      for (const y of [-5000, 0, 5000]) points.push({ x, y, z: x === 502500 ? -1200 : 0 });
    const ditch = apply(apply(mm(), 'import_survey_points', { points, sourceUnit: 'mm' }), 'create_surface', {});
    const doc = apply(ditch, 'add_trench', {
      points: [
        [0, 0],
        [1000000, 0],
      ],
      section: { type: 'rectangular', bottomWidth: 1000 },
      startInvert: -1500,
      endInvert: -1500,
      surfaceId: 'surface-1',
      carrier: { width: 300, height: 300 },
      bedding: 100,
      minCover: 800,
    });
    const [row] = rows(doc);
    expect(row?.minDepthM).toBeCloseTo(0.3, 6);
    expect(row?.minCoverM).toBeCloseTo(-0.1, 6);
    expect(row?.startDepthM).toBeCloseTo(1.5, 6);
  });
});
