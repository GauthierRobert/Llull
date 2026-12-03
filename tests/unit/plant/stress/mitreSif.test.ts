/** Mitred bends in pipe stress (S3P-M11, B31.3 App. D Table D300): closed-form h / k / i per case and the stress model wiring. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { computeMitreSif, type MitreSifValues } from '@aec/plant/stress/code/mitreSif';
import { buildStressModel } from '@aec/plant/stress/model/build';
import { findModel } from '@aec/plant/stress/model/store';
import type { CadDocument } from '@core/model/types';
import { apply, ok } from '../../../helpers/commandAssertions';
import { addTie, cs150Line } from '../piping/rteFixtures';
import { analyzed, anchorAt, baseDoc, cases, conditioned, withModel, withPipe } from './m3Fixtures';

const OD = 114.3;
const WALL = 6.02;
const r2 = (OD - WALL) / 2;
const rad = (deg: number): number => (deg * Math.PI) / 180;

const values = (input: Parameters<typeof computeMitreSif>[0]): MitreSifValues => {
  const result = computeMitreSif(input);
  if ('reason' in result) throw new Error(result.reason);
  return result;
};

describe('computeMitreSif closed forms', () => {
  it('widely spaced (3 cuts of 30 degrees on R 300): h = (1 + cot theta) T / (2 r2), k = 1.52 / h^(5/6), i = 0.9 / h^(2/3)', () => {
    const v = values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 3, radiusMm: 300 });
    const cot = 1 / Math.tan(rad(15));
    const h = ((1 + cot) / 2) * (WALL / r2);
    expect(v.spacing).toBe('widely');
    expect(v.thetaDeg).toBeCloseTo(15, 12);
    expect(v.h).toBeCloseTo(h, 12);
    expect(v.k).toBeCloseTo(Math.max(1, 1.52 / Math.pow(h, 5 / 6)), 9);
    expect(v.ii).toBeCloseTo(Math.max(1, 0.9 / Math.pow(h, 2 / 3)), 9);
    expect(v.io).toBe(v.ii);
    expect(v.effectiveRadiusMm).toBeCloseTo((r2 * (1 + cot)) / 2, 9);
    expect(v.ruleRow).toBe('SIF-MITRE-WIDE');
  });

  it('closely spaced (20 cuts, spacing 2 R tan theta < r2 (1 + tan theta)): h = (cot theta / 2) s T / r2^2, R1 = s cot theta / 2 = R', () => {
    const v = values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 20, radiusMm: 300 });
    const theta = rad(2.25);
    const s = 2 * 300 * Math.tan(theta);
    expect(s).toBeLessThan(r2 * (1 + Math.tan(theta)));
    const h = (s * WALL) / (2 * Math.tan(theta) * r2 * r2);
    expect(v.spacing).toBe('closely');
    expect(v.h).toBeCloseTo(h, 12);
    expect(v.h).toBeCloseTo((WALL * 300) / (r2 * r2), 12);
    expect(v.effectiveRadiusMm).toBeCloseTo(300, 9);
    expect(v.k).toBeCloseTo(Math.max(1, 1.52 / Math.pow(h, 5 / 6)), 9);
    expect(v.ruleRow).toBe('SIF-MITRE-CLOSE');
  });

  it('a single mitre uses the widely spaced formula', () => {
    const v = values({ odMm: OD, wallMm: WALL, turnDeg: 40, joints: 1, radiusMm: 300 });
    expect(v.spacing).toBe('widely');
    expect(v.thetaDeg).toBeCloseTo(20, 12);
  });

  it('refuses closely spaced cuts above 22.5 degrees, a non-physical pipe and a mitre with no turn', () => {
    const over = computeMitreSif({ odMm: OD, wallMm: WALL, turnDeg: 180, joints: 2, radiusMm: 5 });
    expect('reason' in over && over.reason).toContain('22.5');
    expect(computeMitreSif({ odMm: OD, wallMm: 60, turnDeg: 90, joints: 3, radiusMm: 300 })).toHaveProperty('reason');
    expect(computeMitreSif({ odMm: OD, wallMm: WALL, turnDeg: 0, joints: 3, radiusMm: 300 })).toHaveProperty('reason');
  });
});

function mitredModel(joints: number): { bends: Array<{ k: number; ii: number; io: number }>; check: ReturnType<typeof execute> } {
  const line = cs150Line(100, '7001');
  const tie = addTie(line.doc, 'MIT-A', [0, 0, 0], [1, 0, 0]);
  const made = ok(tie.doc, 'route_pipe', {
    lineId: line.lineId,
    from: { portId: tie.id },
    legs: [
      { direction: '+X', length: 3000 },
      { direction: '+Y', length: 3000 },
    ],
    turn: 'mitre',
    mitreJoints: joints,
    radiusMm: 300,
  });
  const runId = (made.data as { runId: string }).runId;
  const model = ok(made.document, 'create_stress_model', { name: 'mitre', pipeIds: [runId], rule: 'B31.3-2018' });
  const modelId = (model.data as { modelId?: string }).modelId ?? (model.affected[0] as string);
  const doc = conditioned(model.document, modelId);
  const built = buildStressModel(doc, findModel(doc, modelId) as never);
  if ('ok' in built) throw new Error(built.message);
  const bends = built.layout.elements
    .filter((element) => element.kind === 'bend')
    .flatMap((element) => (element.bend === undefined ? [] : [element.bend]));
  return { bends, check: execute(doc, 'check_pipe_stress', { modelId }) };
}

describe('a mitred run in pipe stress', () => {
  it('is analysed: the bend elements carry the mitre k and i instead of the smooth-bend values, and the check does not refuse', () => {
    const { bends, check } = mitredModel(3);
    const v = values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 3, radiusMm: 300 });
    expect(bends.length).toBeGreaterThan(0);
    for (const bend of bends) {
      expect(bend.k).toBeCloseTo(v.k, 9);
      expect(bend.ii).toBeCloseTo(v.ii, 9);
    }
    expect(JSON.stringify(check.data ?? check.summary)).not.toContain('PST_COMPONENT_UNSUPPORTED');
  });
});

const CASES = [
  { name: 'SUS', type: 'SUS', basic: ['W'] },
  { name: 'OPE', type: 'OPE', basic: ['W', 'T1'] },
  {
    name: 'EXP',
    type: 'EXP',
    combine: [
      { case: 'OPE', factor: 1 },
      { case: 'SUS', factor: -1 },
    ],
  },
];

/** A 90 degree mitre on DN100 (+X 4000 then +Y 4000) at routed radius `radiusMm` with `joints` cuts, anchored at both ends, with the model document and ids. */
function mitreModel(joints: number, radiusMm: number): { doc: CadDocument; modelId: string; runId: string } {
  const line = cs150Line(100, '7001');
  const tie = addTie(line.doc, 'MIT-B', [0, 0, 0], [1, 0, 0]);
  const made = ok(tie.doc, 'route_pipe', {
    lineId: line.lineId,
    from: { portId: tie.id },
    legs: [
      { direction: '+X', length: 4000 },
      { direction: '+Y', length: 4000 },
    ],
    turn: 'mitre',
    mitreJoints: joints,
    radiusMm,
  });
  const runId = (made.data as { runId: string }).runId;
  const model = ok(made.document, 'create_stress_model', { name: 'mitre', pipeIds: [runId], rule: 'B31.3-2018' });
  const modelId = (model.data as { modelId: string }).modelId;
  let doc = conditioned(model.document, modelId, { temperatures: [{ name: 'T1', tempC: 200 }] });
  doc = anchorAt(anchorAt(doc, modelId, runId, 0), modelId, runId, 8000);
  return { doc: apply(doc, 'set_stress_load_cases', { modelId, cases: CASES }), modelId, runId };
}

const bendsOf = (
  doc: CadDocument,
  modelId: string,
): Array<{ length: number; radiusMm: number; mitre?: { ruleRow: string; spacing: string; effectiveRadiusMm: number } }> => {
  const built = buildStressModel(doc, findModel(doc, modelId) as never);
  if ('ok' in built) throw new Error(built.message);
  return built.layout.elements.flatMap((element) => {
    if (element.kind !== 'bend' || element.bend === undefined) return [];
    const [a, b] = [built.layout.nodes[element.a] as unknown as number[], built.layout.nodes[element.b] as unknown as number[]];
    return [
      {
        length: Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!),
        radiusMm: element.bend.radiusMm,
        ...(element.bend.mitre === undefined ? {} : { mitre: element.bend.mitre }),
      },
    ];
  });
};

const maxExp = (doc: CadDocument, modelId: string): number => {
  const result = analyzed(doc, modelId, { include: ['stresses'] });
  return Math.max(...(result.details?.stresses ?? []).filter((row) => row.case === 'EXP').map((row) => row.stressMPa));
};

describe('a widely spaced mitre flexes over R1, not over the routed radius', () => {
  it('2 cuts on R 1000: two bends of 45 degrees at R1 = r2 (1 + cot 22.5) / 2, together R1 x turn (the chords of the arcs), each with the mitre k and i', () => {
    const { doc, modelId } = mitreModel(2, 1000);
    const v = values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 2, radiusMm: 1000 });
    expect(v.spacing).toBe('widely');
    const bends = bendsOf(doc, modelId);
    expect(bends.length).toBeGreaterThan(0);
    for (const bend of bends) {
      expect(bend.radiusMm).toBeCloseTo(v.effectiveRadiusMm, 9);
      expect(bend.mitre).toMatchObject({ ruleRow: 'SIF-MITRE-WIDE', spacing: 'widely' });
    }
    const total = bends.reduce((sum, bend) => sum + bend.length, 0);
    expect(total).toBeLessThanOrEqual(v.effectiveRadiusMm * (Math.PI / 2) + 1e-6);
    expect(total).toBeGreaterThan(0.98 * v.effectiveRadiusMm * (Math.PI / 2));
    expect(total).toBeLessThan(0.3 * 1000 * (Math.PI / 2));
  });

  it('a closely spaced mitre keeps its arc at the routed radius (R1 = R): 20 cuts on R 300 -> bends add up to R x turn', () => {
    const { doc, modelId } = mitreModel(20, 300);
    const bends = bendsOf(doc, modelId);
    expect(bends.every((bend) => bend.mitre?.spacing === 'closely' && bend.mitre.ruleRow === 'SIF-MITRE-CLOSE')).toBe(true);
    const total = bends.reduce((sum, bend) => sum + bend.length, 0);
    expect(total).toBeGreaterThan(0.98 * 300 * (Math.PI / 2));
    expect(total).toBeLessThanOrEqual(300 * (Math.PI / 2) + 1e-6);
  });

  it('is stiffer than an arc at the routed radius (the old model): EXP stress at least 1.4 x that of a smooth arc of R 1000, and within 15 % below / 35 % above the polygon of smooth R1 bends', () => {
    const { doc, modelId } = mitreModel(2, 1000);
    const mitred = maxExp(doc, modelId);
    const points = [
      [0, 0, 0],
      [4000, 0, 0],
      [4000, 4000, 0],
    ];
    const arcPipe = withPipe(baseDoc(), points, OD);
    const arcModel = withModel(arcPipe.doc, [arcPipe.id], { elbowRadiusFactor: 1000 / OD, maxElementLengthMm: 500 });
    let arc = conditioned(arcModel.doc, arcModel.id, { temperatures: [{ name: 'T1', tempC: 200 }] });
    arc = anchorAt(anchorAt(arc, arcModel.id, arcPipe.id, 0), arcModel.id, arcPipe.id, 8000);
    const arcStress = maxExp(cases(arc, arcModel.id, CASES), arcModel.id);
    expect(mitred).toBeGreaterThan(1.4 * arcStress);
    // The same turn as its polygon of straight segments with smooth bends of R1 at the cuts (the shape the code flexibility is stated for).
    const theta = Math.PI / 8;
    const end = 1000 * Math.tan(theta);
    const polygon = [
      [0, 0, 0],
      [3000 + end, 0, 0],
      [3000 + end + 2 * end * Math.cos(2 * theta), 2 * end * Math.sin(2 * theta), 0],
      [4000, 4000, 0],
    ];
    const r1 = values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 2, radiusMm: 1000 }).effectiveRadiusMm;
    const polyPipe = withPipe(baseDoc(), polygon, OD);
    const polyModel = withModel(polyPipe.doc, [polyPipe.id], { elbowRadiusFactor: r1 / OD, maxElementLengthMm: 500 });
    let poly = conditioned(polyModel.doc, polyModel.id, { temperatures: [{ name: 'T1', tempC: 200 }] });
    const length = polygon
      .slice(1)
      .reduce((sum, point, i) => sum + Math.hypot(point[0]! - polygon[i]![0]!, point[1]! - polygon[i]![1]!), 0);
    poly = anchorAt(anchorAt(poly, polyModel.id, polyPipe.id, 0), polyModel.id, polyPipe.id, length);
    const polyStress = maxExp(cases(poly, polyModel.id, CASES), polyModel.id);
    expect(mitred).toBeGreaterThan(0.85 * polyStress);
    expect(mitred).toBeLessThan(1.35 * polyStress);
  });

  it('analyze_pipe_stress reports the mitre rule row and R1 in its provenance, and a B31J edition keeps the PST_SIF_EDITION warning', () => {
    const { doc, modelId } = mitreModel(2, 1000);
    const result = analyzed(doc, modelId) as unknown as {
      provenance: { mitreSifRows: Array<{ ruleRow: string; effectiveRadiusMm: number; elements: number }> };
    };
    expect(result.provenance.mitreSifRows).toEqual([
      expect.objectContaining({
        ruleRow: 'SIF-MITRE-WIDE',
        effectiveRadiusMm: expect.closeTo(values({ odMm: OD, wallMm: WALL, turnDeg: 90, joints: 2, radiusMm: 1000 }).effectiveRadiusMm, 9),
      }),
    ]);
    const edition = apply(doc, 'update_stress_model', { modelId, rule: 'B31.3-2020' });
    const data2 = analyzed(edition, modelId);
    expect(data2.findings.map((finding) => finding.code)).toContain('PST_SIF_EDITION');
  });
});
