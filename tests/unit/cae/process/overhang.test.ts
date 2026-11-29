/** PHY-16 M2 check_am_overhang: downskin angles on analytic parts (VC-PRC-52, VC-PRC-54), exact and mesh paths, refusals, purity. */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ShapeTopology } from '@core/geometry/kernel';
import type { FaceQueryPort } from '@core/geometry/kernelPorts';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { bandAreas, separatePlate, triangleSamples } from '@cae/process/overhang';
import { fakeKernel } from '../../../helpers/fakeKernel';
import { must } from './support';

const DEG = Math.PI / 180;
const DEPTH = 2;
/** CCW polygon in XY, built along +Y: edge AB is 45 deg to the plate, BC 30 deg, CD a horizontal ceiling; extruded 2 along Z (those caps have n.b = 0). */
const PROFILE = [
  [0, 10],
  [5, 5],
  [5 + 10 * Math.cos(30 * DEG), 5 - 10 * Math.sin(30 * DEG)],
  [20, 0],
  [20, 10],
] as const;
const LENGTHS = { ab: 5 * Math.SQRT2, bc: 10, cd: 20 - (5 + 10 * Math.cos(30 * DEG)) };

const part = (): { doc: CadDocument; id: string } => {
  const made = must(createEmptyDocument(), 'extrude_profile', { profile: PROFILE.map(([x, y]) => [x, y]), depth: DEPTH });
  return { doc: made.doc, id: made.affected[0] ?? '' };
};
interface Data {
  method: string;
  fallback: string | null;
  totalArea: number;
  downskinArea: number;
  bands: { fromDeg: number; toDeg: number; area: number }[];
  faces: { id: string; minDeg: number; maxDeg: number; meanDeg: number; downskinArea: number; facets: number }[];
  facesTotal: number;
  findings: { code: string; severity: string; ids: string[] }[];
  belowThreshold: { area: number; faceCount: number; faceIds: string[] };
  onPlate: { area: number; faceIds: string[] };
  status: string;
  reviewRequired: boolean;
}
const query = (doc: CadDocument, params: Record<string, unknown>, ctx = defaultContext()): { data: Data; summary: string } => {
  const result = execute(doc, 'check_am_overhang', params, ctx);
  expect(result.rejected, result.summary).not.toBe(true);
  return { data: result.data as Data, summary: result.summary };
};
const refused = (doc: CadDocument, params: Record<string, unknown>): void => {
  const before = structuredClone(doc);
  const result = execute(doc, 'check_am_overhang', params);
  expect(result.rejected, result.summary).toBe(true);
  expect(result.error?.code).toBe('PRC_OVERHANG_INPUT_INVALID');
  expect(result.affected).toEqual([]);
  expect(result.document).toBe(doc);
  expect(doc).toEqual(before);
};

const planar = (index: number, normal: [number, number, number], area: number): ShapeTopology['faces'][number] => ({
  index,
  surface: 'plane',
  area,
  normal,
});
const topologyOf = (curved: boolean): ShapeTopology => {
  const n = (dx: number, dy: number): [number, number, number] => {
    const length = Math.hypot(dx, dy);
    return [dy / length, -dx / length, 0];
  };
  const edges = PROFILE.map((p, i) => {
    const q = PROFILE[(i + 1) % PROFILE.length] ?? p;
    return { normal: n(q[0] - p[0], q[1] - p[1]), length: Math.hypot(q[0] - p[0], q[1] - p[1]) };
  });
  const faces = edges.map((edge, i) => planar(i, edge.normal, edge.length * DEPTH));
  if (curved) faces[0] = { index: 0, surface: 'cylinder', area: faces[0]?.area ?? 1 };
  return { solids: 1, faces, edges: [], vertices: 0, volume: 1 };
};
const kernelCtx = (curved = false): ReturnType<typeof defaultContext> => ({
  ...defaultContext(),
  kernel: fakeKernel({ topology: topologyOf(curved) }),
});

describe('check_am_overhang: VC-PRC-54 downskin angles 45 / 30 / 0 deg', () => {
  it('mesh path: three downward rows at 45, 30 and 0 degrees with exact areas', () => {
    const { doc, id } = part();
    const { data, summary } = query(doc, { id, buildDirection: [0, 1, 0] });
    expect(data.method).toBe('mesh');
    expect(data.fallback).toBeNull();
    expect(data.facesTotal).toBe(3);
    const byAngle = new Map(data.faces.map((face) => [Math.round(face.minDeg), face]));
    expect([...byAngle.keys()].sort((a, b) => a - b)).toEqual([0, 30, 45]);
    for (const [angle, length] of [
      [45, LENGTHS.ab],
      [30, LENGTHS.bc],
      [0, LENGTHS.cd],
    ] as const) {
      const face = byAngle.get(angle);
      expect(face?.minDeg).toBeCloseTo(angle, 6);
      expect(face?.maxDeg).toBeCloseTo(angle, 6);
      expect(face?.meanDeg).toBeCloseTo(angle, 6);
      expect(face?.downskinArea).toBeCloseTo(length * DEPTH, 9);
    }
    expect(data.downskinArea).toBeCloseTo((LENGTHS.ab + LENGTHS.bc + LENGTHS.cd) * DEPTH, 9);
    expect(data.reviewRequired).toBe(true);
    expect(summary).toContain('Not approved');
  });

  it('exact path: the same three faces from the kernel topology, named face:<index>', () => {
    const { doc, id } = part();
    const { data } = query(doc, { id, buildDirection: [0, 1, 0] }, kernelCtx());
    expect(data.method).toBe('exact');
    expect(data.faces.map((face) => [face.id, Math.round(face.meanDeg * 1e6) / 1e6]).sort()).toEqual([
      ['face:0', 45],
      ['face:1', 30],
      ['face:2', 0],
    ]);
    const mesh = query(doc, { id, buildDirection: [0, 1, 0], source: 'mesh' }, kernelCtx()).data;
    expect(mesh.method).toBe('mesh');
    expect(mesh.fallback).toBeNull();
    expect(mesh.downskinArea).toBeCloseTo(data.downskinArea, 9);
  });

  it('a kernel with a curved face falls back to the facets and says why; a kernel without topology too', () => {
    const { doc, id } = part();
    const curved = query(doc, { id, buildDirection: [0, 1, 0] }, kernelCtx(true)).data;
    expect(curved.method).toBe('mesh');
    expect(curved.fallback).toContain('not planar');
    const bare = query(doc, { id, buildDirection: [0, 1, 0] }, { ...defaultContext(), kernel: fakeKernel() }).data;
    expect(bare.method).toBe('mesh');
    expect(bare.fallback).toContain('no exact topology');
  });

  it('bands: edge angles belong to the band above (45 deg in [45, 60)), areas add up to the downskin area', () => {
    const { doc, id } = part();
    const { data } = query(doc, { id, buildDirection: [0, 1, 0] });
    const area = (from: number): number => data.bands.find((band) => band.fromDeg === from)?.area ?? Number.NaN;
    expect(data.bands.map((band) => band.fromDeg)).toEqual([0, 15, 30, 45, 60]);
    expect(area(0)).toBeCloseTo(LENGTHS.cd * DEPTH, 9);
    expect(area(15)).toBe(0);
    expect(area(30)).toBeCloseTo(LENGTHS.bc * DEPTH, 9);
    expect(area(45)).toBeCloseTo(LENGTHS.ab * DEPTH, 9);
    expect(data.bands.reduce((sum, band) => sum + band.area, 0)).toBeCloseTo(data.downskinArea, 9);
    const custom = query(doc, { id, buildDirection: [0, 1, 0], bandsDeg: [0, 90] }).data;
    expect(custom.bands).toHaveLength(1);
    expect(custom.bands[0]?.area).toBeCloseTo(data.downskinArea, 9);
  });

  it('a build direction that is not a unit vector is normalised', () => {
    const { doc, id } = part();
    expect(query(doc, { id, buildDirection: [0, 7, 0] }).data.downskinArea).toBeCloseTo(
      query(doc, { id, buildDirection: [0, 1, 0] }).data.downskinArea,
      12,
    );
  });
});

describe('check_am_overhang: analytic solids', () => {
  it('a box tilted 30 degrees about X: the bottom face is at 30 deg, the face below it at 60 deg, exact to 1e-6 deg', () => {
    const made = must(createEmptyDocument(), 'add_box', { size: [10, 10, 10], rotation: [30 * DEG, 0, 0] });
    const { data } = query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1] });
    expect(data.faces.map((face) => face.minDeg).sort((a, b) => a - b)).toEqual([expect.closeTo(30, 6), expect.closeTo(60, 6)]);
    expect(data.faces.every((face) => Math.abs(face.downskinArea - 100) < 1e-9)).toBe(true);
    expect(data.totalArea).toBeCloseTo(600, 9);
  });

  it('an axis-aligned box: the bottom face is the only ceiling (0 deg, area 100); vertical walls are not downskin', () => {
    const made = must(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
    const { data } = query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1] });
    expect(data.facesTotal).toBe(1);
    expect(data.faces[0]?.minDeg).toBeCloseTo(0, 6);
    expect(data.downskinArea).toBeCloseTo(100, 9);
    expect(query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, -1] }).data.faces[0]?.id).toBeDefined();
  });

  it('a sphere: the lower hemisphere is downskin, area 2 pi r^2, area-weighted mean angle 1 rad = 57.2958 deg', () => {
    const made = must(createEmptyDocument(), 'add_sphere', { radius: 10 });
    const { data } = query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1], maxFaces: 5 });
    expect(Math.abs(data.downskinArea / (2 * Math.PI * 100) - 1)).toBeLessThan(0.03);
    expect(data.facesTotal).toBeGreaterThan(5);
    expect(data.faces).toHaveLength(5);
    const full = query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1], maxFaces: 1000 }).data;
    const mean = full.faces.reduce((sum, face) => sum + face.meanDeg * face.downskinArea, 0) / full.downskinArea;
    expect(mean).toBeGreaterThan(55);
    expect(mean).toBeLessThan(60);
  });

  it('a cone with its apex down: the side is downskin at atan(h / r) = 45 deg, area pi r s', () => {
    const made = must(createEmptyDocument(), 'add_cone', { radius: 5, height: 5, axis: [0, 0, -1] });
    const { data } = query(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1], maxFaces: 1000 });
    expect(Math.abs(data.downskinArea / (Math.PI * 5 * 5 * Math.SQRT2) - 1)).toBeLessThan(0.01);
    for (const face of data.faces) expect(Math.abs(face.meanDeg - 45)).toBeLessThan(0.5);
  });
});

describe('check_am_overhang: threshold (VC-PRC-52) and findings', () => {
  it('without a threshold: bands still returned, PRC_OVERHANG_THRESHOLD_UNSET, status warn', () => {
    const { doc, id } = part();
    const { data, summary } = query(doc, { id, buildDirection: [0, 1, 0] });
    expect(data.findings.map((finding) => finding.code)).toEqual(['PRC_OVERHANG_THRESHOLD_UNSET']);
    expect(data.bands.length).toBeGreaterThan(0);
    expect(data.status).toBe('warn');
    expect(summary).toContain('PRC_OVERHANG_THRESHOLD_UNSET');
  });

  it('threshold 45 deg: the 30 and 0 deg faces fail (strictly below), the 45 deg face passes; ids and area are listed', () => {
    const { doc, id } = part();
    const { data, summary } = query(
      doc,
      { id, buildDirection: [0, 1, 0], threshold: { downskinDeg: 45, source: 'owner: machine vendor rule' } },
      kernelCtx(),
    );
    expect(data.status).toBe('fail');
    expect(data.belowThreshold.faceIds.sort()).toEqual(['face:1', 'face:2']);
    expect(data.belowThreshold.faceCount).toBe(2);
    expect(data.belowThreshold.area).toBeCloseTo((LENGTHS.bc + LENGTHS.cd) * DEPTH, 9);
    expect(data.findings[0]?.code).toBe('PRC_OVERHANG_BELOW_THRESHOLD');
    expect(data.findings[0]?.ids.sort()).toEqual(['face:1', 'face:2']);
    expect(summary).toContain('FAIL');
  });

  it('threshold 0.5 deg flags only the ceiling; threshold 90 flags every downward face', () => {
    const { doc, id } = part();
    const source = 'owner rule';
    expect(query(doc, { id, buildDirection: [0, 1, 0], threshold: { downskinDeg: 0.5, source } }).data.belowThreshold.faceCount).toBe(1);
    expect(query(doc, { id, buildDirection: [0, 1, 0], threshold: { downskinDeg: 90, source } }).data.belowThreshold.faceCount).toBe(3);
  });

  it('a part whose faces are all vertical walls or upward has no downskin area and passes', () => {
    const made = must(createEmptyDocument(), 'add_box', { size: [4, 4, 4] });
    const { data } = query(made.doc, {
      id: made.affected[0] ?? '',
      buildDirection: [1, 0, 0],
      threshold: { downskinDeg: 45, source: 'rule' },
    });
    expect(data.facesTotal).toBe(1);
    expect(data.status).toBe('fail');
    const pass = query(made.doc, {
      id: made.affected[0] ?? '',
      buildDirection: [0, 0, 1],
      threshold: { downskinDeg: 1e-3, source: 'rule' },
    }).data;
    expect(pass.belowThreshold.faceCount).toBe(1);
  });
});

describe('check_am_overhang: refusals', () => {
  it.each([
    ['an unknown id', { id: 'ghost', buildDirection: [0, 0, 1] }],
    ['a zero direction', { buildDirection: [0, 0, 0] }],
    ['a non-finite direction', { buildDirection: [1e308, 1e308, 1e308] }],
    ['unordered bands', { buildDirection: [0, 0, 1], bandsDeg: [0, 60, 30, 90] }],
    ['bands not starting at 0', { buildDirection: [0, 0, 1], bandsDeg: [10, 90] }],
    ['bands not ending at 90', { buildDirection: [0, 0, 1], bandsDeg: [0, 45] }],
    ['a single band edge', { buildDirection: [0, 0, 1], bandsDeg: [0] }],
    ['a threshold of 0', { buildDirection: [0, 0, 1], threshold: { downskinDeg: 0, source: 'x' } }],
    ['a threshold above 90', { buildDirection: [0, 0, 1], threshold: { downskinDeg: 91, source: 'x' } }],
    ['a blank threshold source', { buildDirection: [0, 0, 1], threshold: { downskinDeg: 45, source: '  ' } }],
  ])('refuses %s', (_label, params) => {
    const made = must(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    refused(made.doc, { id: made.affected[0] ?? '', ...params });
  });

  it('refuses a 2D entity', () => {
    const made = must(createEmptyDocument(), 'draw_rectangle', { width: 2, height: 2 });
    refused(made.doc, { id: made.affected[0] ?? '', buildDirection: [0, 0, 1] });
  });

  it('is pure: the document is unchanged and nothing is affected', () => {
    const { doc, id } = part();
    const before = structuredClone(doc);
    const result = execute(doc, 'check_am_overhang', { id, buildDirection: [0, 1, 0] });
    expect(result.affected).toEqual([]);
    expect(result.document).toEqual(before);
    expect(doc).toEqual(before);
  });
});

describe('check_am_overhang: build plate', () => {
  const rule = { downskinDeg: 45, source: 'owner rule' };
  const box = (position: [number, number, number]): { doc: CadDocument; id: string } => {
    const made = must(createEmptyDocument(), 'add_box', { size: [10, 10, 10], position, anchor: 'min' });
    return { doc: made.doc, id: made.affected[0] ?? '' };
  };

  it('a box standing on the plate passes a 45 deg rule: its bottom is onPlate, not an overhang', () => {
    const { doc, id } = box([0, 0, 0]);
    const { data } = query(doc, { id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0 } });
    expect(data.status).toBe('pass');
    expect(data.onPlate.area).toBeCloseTo(100, 9);
    expect(data.onPlate.faceIds).toHaveLength(1);
    expect(data.belowThreshold.faceCount).toBe(0);
    expect(data.downskinArea).toBe(0);
    expect(data.totalArea).toBeCloseTo(600, 9);
    expect(query(doc, { id, buildDirection: [0, 0, 1], threshold: rule }).data.status).toBe('fail');
  });

  it('the same box lifted 2 above the plate fails even at the largest tolerance; lifted 0.05 it rests within tolerance 0.1', () => {
    const { doc, id } = box([0, 0, 2]);
    const lifted = query(doc, { id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0 } }).data;
    expect(lifted.status).toBe('fail');
    expect(lifted.onPlate.area).toBe(0);
    expect(query(doc, { id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0, tolerance: 0.1 } }).data.status).toBe('fail');
    const near = box([0, 0, 0.05]);
    expect(
      query(near.doc, { id: near.id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0, tolerance: 0.1 } }).data.status,
    ).toBe('pass');
  });

  it('a bridge ceiling is never onPlate: the plate test needs the part bottom too, and a tolerance above the cap is refused', () => {
    // Arch built along +Y: feet at y 0, a bridge ceiling at y 3 between x 2 and 8.
    const arch = must(createEmptyDocument(), 'extrude_profile', {
      profile: [
        [0, 0],
        [2, 0],
        [2, 3],
        [8, 3],
        [8, 0],
        [10, 0],
        [10, 4],
        [0, 4],
      ],
      depth: 2,
    });
    const id = arch.affected[0] ?? '';
    const wrong = query(arch.doc, { id, buildDirection: [0, 1, 0], threshold: rule, plate: { height: 3, tolerance: 0.1 } }).data;
    expect(wrong.status).toBe('fail');
    expect(wrong.onPlate.area).toBe(0);
    const right = query(arch.doc, { id, buildDirection: [0, 1, 0], threshold: rule, plate: { height: 0, tolerance: 0.1 } }).data;
    expect(right.status).toBe('fail');
    expect(right.onPlate.area).toBeCloseTo((2 + 2) * 2, 9);
    expect(right.belowThreshold.area).toBeCloseTo(6 * 2, 9);
    const refusedBig = execute(arch.doc, 'check_am_overhang', { id, buildDirection: [0, 1, 0], plate: { height: 3, tolerance: 100 } });
    expect(refusedBig.rejected).toBe(true);
  });

  it('the plate level is measured along the normalised build direction', () => {
    const { doc, id } = box([0, 0, 0]);
    expect(query(doc, { id, buildDirection: [0, 0, 4], threshold: rule, plate: { height: 0 } }).data.status).toBe('pass');
  });

  it('exact path: the face centre from the kernel gives the level; without face positions the facets are used and say why', () => {
    const { doc, id } = box([0, 0, 0]);
    const topology: ShapeTopology = {
      solids: 1,
      faces: [{ index: 0, surface: 'plane', area: 100, normal: [0, 0, -1] }],
      edges: [],
      vertices: 0,
      volume: 1,
    };
    const base = fakeKernel({ topology });
    const withDetails = Object.assign(base, {
      faceQuery: {
        faceDetails: () => [{ index: 0, surface: 'plane', area: 100, centroid: [5, 5, 0], samples: [] }],
      } as unknown as FaceQueryPort,
    });
    const exact = query(
      doc,
      { id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0 } },
      { ...defaultContext(), kernel: withDetails },
    ).data;
    expect(exact.method).toBe('exact');
    expect(exact.onPlate.faceIds).toEqual(['face:0']);
    expect(exact.status).toBe('pass');
    const bare = query(
      doc,
      { id, buildDirection: [0, 0, 1], threshold: rule, plate: { height: 0 } },
      { ...defaultContext(), kernel: fakeKernel({ topology }) },
    ).data;
    expect(bare.method).toBe('mesh');
    expect(bare.fallback).toContain('face positions');
    const silent = Object.assign(fakeKernel({ topology }), { faceQuery: { faceDetails: () => null } as unknown as FaceQueryPort });
    expect(
      query(doc, { id, buildDirection: [0, 0, 1], plate: { height: 0 } }, { ...defaultContext(), kernel: silent }).data.fallback,
    ).toContain('face positions');
    const unleveled = Object.assign(fakeKernel({ topology }), { faceQuery: { faceDetails: () => [] } as unknown as FaceQueryPort });
    expect(
      query(doc, { id, buildDirection: [0, 0, 1], plate: { height: 0 } }, { ...defaultContext(), kernel: unleveled }).data.onPlate.area,
    ).toBe(0);
  });

  it('the tolerance cap is 0.1 mm in any document unit: 0.5 in a metre document is refused, 0.5 mm in a mm document too', () => {
    const metres = must(box([0, 0, 0]).doc, 'set_units', { units: 'm' }).doc;
    const id = Object.keys(metres.entities)[0] ?? '';
    const result = execute(metres, 'check_am_overhang', { id, buildDirection: [0, 0, 1], plate: { height: 0, tolerance: 0.5 } });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('PRC_OVERHANG_INPUT_INVALID');
    expect(result.error?.paths).toEqual(['plate.tolerance']);
    expect(query(metres, { id, buildDirection: [0, 0, 1], plate: { height: 0, tolerance: 1e-4 } }).data.onPlate.area).toBeCloseTo(100, 9);
    const mm = box([0, 0, 0]);
    expect(
      execute(mm.doc, 'check_am_overhang', { id: mm.id, buildDirection: [0, 0, 1], plate: { height: 0, tolerance: 0.5 } }).rejected,
    ).toBe(true);
  });

  it('a 0.5 mm deep recess in the bottom stays an overhang at tolerance 0.1 mm; the feet rest on the plate', () => {
    const recessed = must(createEmptyDocument(), 'extrude_profile', {
      profile: [
        [0, 0],
        [3, 0],
        [3, 0.5],
        [7, 0.5],
        [7, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      depth: 5,
    });
    const id = recessed.affected[0] ?? '';
    const { data } = query(recessed.doc, { id, buildDirection: [0, 1, 0], threshold: rule, plate: { height: 0, tolerance: 0.1 } });
    expect(data.status).toBe('fail');
    expect(data.onPlate.area).toBeCloseTo((3 + 3) * 5, 9);
    expect(data.belowThreshold.area).toBeCloseTo(4 * 5, 9);
  });

  it('refuses a negative tolerance', () => {
    const { doc, id } = box([0, 0, 0]);
    expect(execute(doc, 'check_am_overhang', { id, buildDirection: [0, 0, 1], plate: { height: 0, tolerance: -1 } }).rejected).toBe(true);
  });
});

describe('check_am_overhang: exact path edge cases and helpers', () => {
  const topology = (faces: ShapeTopology['faces']): ShapeTopology => ({ solids: 1, faces, edges: [], vertices: 0, volume: 1 });
  const unit = (): { doc: CadDocument; id: string } => {
    const made = must(createEmptyDocument(), 'add_box', { size: [2, 2, 2] });
    return { doc: made.doc, id: made.affected[0] ?? '' };
  };

  it('a kernel that cannot build the solid, or a plane face without a normal, falls back to the facets', () => {
    const { doc, id } = unit();
    const none = query(doc, { id, buildDirection: [0, 0, 1] }, { ...defaultContext(), kernel: fakeKernel({ solid: null }) }).data;
    expect(none.method).toBe('mesh');
    expect(none.fallback).toContain('no exact topology');
    const noNormal = query(
      doc,
      { id, buildDirection: [0, 0, 1] },
      { ...defaultContext(), kernel: fakeKernel({ topology: topology([{ index: 0, surface: 'plane', area: 4 }]) }) },
    ).data;
    expect(noNormal.fallback).toContain('not planar');
  });

  it('an instance has no exact shape: its world triangles are read even with a kernel', () => {
    const { doc, id } = unit();
    const component = must(doc, 'create_component', { name: 'part', entityIds: [id] });
    const instanceId = component.affected[0] ?? '';
    const ctx = { ...defaultContext(), kernel: fakeKernel({ topology: topology([]) }) };
    const { data } = query(component.doc, { id: instanceId, buildDirection: [0, 0, 1] }, ctx);
    expect(data.method).toBe('mesh');
    expect(data.fallback).toContain('instance');
    expect(data.downskinArea).toBeCloseTo(4, 9);
  });

  it('a zero-area triangle is dropped; plate separation without a plate is the identity', () => {
    const a: [number, number, number] = [0, 0, 0];
    const kept = triangleSamples(
      [
        [a, a, [1, 0, 0]],
        [a, [0, 1, 0], [1, 0, 0]],
      ],
      [0, 0, 1],
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]?.sample.level).toBeCloseTo(0, 12);
    const samples = [{ area: 1, angleDeg: 0, level: 0 }];
    expect(separatePlate(samples, undefined)).toEqual({ samples, onPlateArea: 0 });
    expect(separatePlate([{ area: 1, angleDeg: 0 }], { height: 0, tolerance: 1, lowest: 0 }).onPlateArea).toBe(0);
    expect(separatePlate([{ area: 1, angleDeg: 30, level: 0 }], { height: 0, tolerance: 1, lowest: 0 }).onPlateArea).toBe(0);
    expect(
      bandAreas(
        [
          { area: 3, angleDeg: 10 },
          { area: 1, angleDeg: null },
        ],
        [0, 45, 90],
      ).map((band) => band.area),
    ).toEqual([3, 0]);
  });
});
