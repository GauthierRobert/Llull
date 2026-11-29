/** PHY-16 M2 check_am_overhang: downskin angles on analytic parts (VC-PRC-52, VC-PRC-54), exact and mesh paths, refusals, purity. */
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ShapeTopology } from '@core/geometry/kernel';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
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
