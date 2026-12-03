/** Mitred bends in pipe stress (S3P-M11, B31.3 App. D Table D300): closed-form h / k / i per case and the stress model wiring. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { computeMitreSif, type MitreSifValues } from '@aec/plant/stress/code/mitreSif';
import { buildStressModel } from '@aec/plant/stress/model/build';
import { findModel } from '@aec/plant/stress/model/store';
import { ok } from '../../../helpers/commandAssertions';
import { addTie, cs150Line } from '../piping/rteFixtures';
import { conditioned } from './m3Fixtures';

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
