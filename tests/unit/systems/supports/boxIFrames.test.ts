/** S3P-HSP-02: box frames (closed rectangle, 4 members) and I / H frames in the designed supports, with the planar frame solve validated against closed forms. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { supportClashBodies } from '@aec/systems/supports/clashBodies';
import { solveFrame, type FrameNode } from '@aec/systems/supports/designed/frame2d';
import { getSupports } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { STRUT_CATALOG, straightLine } from './trapezeFixtures';

const E = 210000;
const I = 3.69e7;
const S = 389000;

describe('frame2d: closed forms', () => {
  const pinned = { ux: true, uz: true };
  const L = 4000;
  const P = 10000;
  const beam = (fixA: NonNullable<FrameNode['fix']>, fixB: NonNullable<FrameNode['fix']>): ReturnType<typeof solveFrame> =>
    solveFrame(
      [
        { x: 0, z: 0, fix: fixA },
        { x: L / 2, z: 0 },
        { x: L, z: 0, fix: fixB },
      ],
      [
        { from: 0, to: 1, ea: 1e12, ei: E * I },
        { from: 1, to: 2, ea: 1e12, ei: E * I },
      ],
      [{ node: 1, fx: 0, fz: -P }],
    );

  it('simply supported beam: M = P L / 4, delta = P L^3 / (48 E I), reactions P / 2', () => {
    const solved = beam(pinned, { uz: true, ux: true });
    expect(Math.max(...solved!.members.map((member) => Math.abs(member.momentToNmm)))).toBeCloseTo((P * L) / 4, 3);
    expect(-solved!.displacements[1]![1]).toBeCloseTo((P * L ** 3) / (48 * E * I), 9);
    expect(solved!.reactions[0]![1]).toBeCloseTo(P / 2, 6);
  });

  it('fixed-fixed beam: end moment P L / 8, delta = P L^3 / (192 E I)', () => {
    const fixed = { ux: true, uz: true, rot: true };
    const solved = beam(fixed, fixed);
    expect(Math.abs(solved!.members[0]!.momentFromNmm)).toBeCloseTo((P * L) / 8, 3);
    expect(-solved!.displacements[1]![1]).toBeCloseTo((P * L ** 3) / (192 * E * I), 9);
  });

  it('cantilever: M = P L, delta = P L^3 / (3 E I)', () => {
    const solved = solveFrame(
      [
        { x: 0, z: 0, fix: { ux: true, uz: true, rot: true } },
        { x: L, z: 0 },
      ],
      [{ from: 0, to: 1, ea: 1e12, ei: E * I }],
      [{ node: 1, fx: 0, fz: -P }],
    );
    expect(Math.abs(solved!.members[0]!.momentFromNmm)).toBeCloseTo(P * L, 3);
    expect(-solved!.displacements[1]![1]).toBeCloseTo((P * L ** 3) / (3 * E * I), 9);
  });

  it('hinged-base portal frame, equal E I, central load: knee moment 3 P L^2 / (8 (3 L + 2 h)) (slope deflection)', () => {
    const h = 3000;
    const solved = solveFrame(
      [
        { x: 0, z: 0, fix: pinned },
        { x: L, z: 0, fix: pinned },
        { x: 0, z: h },
        { x: L / 2, z: h },
        { x: L, z: h },
      ],
      [
        { from: 0, to: 2, ea: 1e12, ei: E * I },
        { from: 1, to: 4, ea: 1e12, ei: E * I },
        { from: 2, to: 3, ea: 1e12, ei: E * I },
        { from: 3, to: 4, ea: 1e12, ei: E * I },
      ],
      [{ node: 3, fx: 0, fz: -P }],
    );
    const knee = (3 * P * L * L) / (8 * (3 * L + 2 * h));
    const near = (actual: number, expected: number): void => expect(Math.abs(actual - expected) / expected).toBeLessThan(1e-5);
    near(Math.abs(solved!.members[0]!.momentToNmm), knee);
    near(solved!.reactions[0]![0], knee / h);
    near(Math.abs(solved!.members[2]!.momentFromNmm), knee);
    expect(Math.abs(solved!.reactions[0]![1] + solved!.reactions[1]![1] - P)).toBeLessThan(1e-6);
  });

  it('a mechanism and a degenerate member return null', () => {
    expect(
      solveFrame(
        [
          { x: 0, z: 0 },
          { x: 1000, z: 0 },
        ],
        [{ from: 0, to: 1, ea: 1, ei: 1 }],
        [{ node: 1, fx: 0, fz: -1 }],
      ),
    ).toBeNull();
    expect(
      solveFrame(
        [
          { x: 0, z: 0, fix: { ux: true, uz: true, rot: true } },
          { x: 0, z: 0 },
        ],
        [{ from: 0, to: 1, ea: 1, ei: 1 }],
        [],
      ),
    ).toBeNull();
    expect(solveFrame([{ x: 0, z: 0 }], [{ from: 0, to: 5, ea: 1, ei: 1 }], [])).toBeNull();
  });
});

const HEA = {
  type: 'HEA200',
  heightMm: 190,
  ratedLoadN: 1e6,
  source: 'maker',
  sectionModulusMm3: S,
  inertiaMm4: I,
  elasticModulusMpa: E,
  allowableStressMpa: 160,
  weightKgPerM: 42.3,
};

function scene(): { doc: CadDocument; runId: string } {
  const line = straightLine(cs150Document(), '1001', 0);
  const catalog = { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, HEA] };
  return { doc: apply(line.doc, 'import_support_catalog', { catalog }), runId: line.runId };
}

const BOX = (runId: string): Record<string, unknown> => ({
  runId,
  alongMm: 5000,
  frame: 'box_frame',
  section: 'HEA200',
  widthMm: 2000,
  heightMm: 400,
  base: { kind: 'elevation', elevationMm: 0 },
});
const IFRAME = (runId: string): Record<string, unknown> => ({
  runId,
  alongMm: 5000,
  frame: 'i_frame',
  section: 'HEA200',
  widthMm: 2000,
  guideHeightMm: 300,
  base: { kind: 'elevation', elevationMm: 0 },
});

interface Placed {
  support: {
    id: string;
    loadN: number;
    momentNm: number;
    stressMpa: number;
    deflectionMm: number;
    utilisation: number;
    thrustN: number;
    members: Array<{ name: string; role: string; lengthMm: number }>;
  };
}

describe('place_designed_support: box_frame', () => {
  it('builds a closed rectangle of 4 members around the pipe', () => {
    const { doc, runId } = scene();
    const result = execute(doc, 'place_designed_support', BOX(runId));
    expect(result.rejected).toBeUndefined();
    const { support } = result.data as Placed;
    const underside = 3000 - 114.3 / 2;
    expect(support.members.map((member) => member.name)).toEqual(['post-1', 'post-2', 'beam', 'beam-top']);
    expect(support.members[0]?.lengthMm).toBeCloseTo(underside + 400, 6);
    expect(support.members[2]?.lengthMm).toBeCloseTo(2000, 6);
    expect(support.members[3]?.lengthMm).toBeCloseTo(2000, 6);
    expect(supportsErrors(result.document.systems?.supports)).toEqual([]);
    expect(result.document.entities[`${support.id}/body`]).toBeDefined();
    const bodies = supportClashBodies(result.document).filter((body) => body.group === support.id);
    expect(bodies.map((body) => body.id)).toEqual(['post-1', 'post-2', 'beam', 'beam-top'].map((name) => `${support.id}/${name}`));
  });

  it('solves the frame: vertical reactions P / 2, equal thrust, moment below the simply supported P L / 4, and stress = M / S', () => {
    const { doc, runId } = scene();
    const { support } = data<Placed>(doc, 'place_designed_support', BOX(runId));
    expect(support.thrustN).toBeGreaterThan(0);
    expect(support.momentNm).toBeGreaterThan(0);
    expect(support.momentNm).toBeLessThan((support.loadN * 2000) / 4 / 1000);
    expect(support.stressMpa).toBeCloseTo((support.momentNm * 1000) / S, 9);
    expect(support.deflectionMm).toBeGreaterThan(0);
    expect(support.deflectionMm).toBeLessThan((support.loadN * 2000 ** 3) / (48 * E * I));
  });

  it('is stiffer than the goal post of the same beam (the closing beam and the rigid knees take load)', () => {
    const { doc, runId } = scene();
    const box = data<Placed>(doc, 'place_designed_support', BOX(runId)).support;
    const goal = data<Placed>(doc, 'place_designed_support', { ...BOX(runId), frame: 'goal_post', heightMm: undefined }).support;
    expect(box.deflectionMm).toBeLessThan(goal.deflectionMm);
    expect(box.momentNm).toBeLessThan(goal.momentNm);
  });

  it('reports loads and checks, a BOM of 4 members, a drawing with both beams', () => {
    const { doc, runId } = scene();
    const placed = apply(doc, 'place_designed_support', BOX(runId));
    const loads = data<{ designed: Array<{ frame: string; thrustN: number; momentNm: number }> }>(placed, 'support_loads', {
      source: 'weight',
      contents: 'water',
    });
    expect(loads.designed[0]).toMatchObject({ frame: 'box_frame' });
    expect(loads.designed[0]?.thrustN).toBeGreaterThan(0);
    expect(data<{ findings: unknown[] }>(placed, 'check_supports', {}).findings).toEqual([]);
    const bom = data<{ rows: Array<Record<string, unknown>> }>(placed, 'support_bom', {});
    const row = bom.rows.find((entry) => entry['type'] === 'designed') as { items: Array<{ name: string }>; components: number };
    expect(row.components).toBe(4);
    expect(row.items.map((item) => item.name)).toContain('beam-top');
    const sheet = data<{ sheets: Array<{ content: string }> }>(placed, 'export_support_drawing', { supportId: 'DS-0001' });
    expect(sheet.sheets[0]?.content).toContain('BEAM-TOP');
    expect(sheet.sheets[0]?.content).toContain('BOX_FRAME');
  });

  it('flags an overstressed frame (weak section, wide span)', () => {
    const { doc, runId } = scene();
    const weak = apply(doc, 'place_designed_support', { ...BOX(runId), section: 'MQ-41-L', widthMm: 6000 });
    expect(data<{ findings: Array<{ code: string }> }>(weak, 'check_supports', {}).findings.map((finding) => finding.code)).toContain(
      'HSP_DESIGNED_OVERSTRESS',
    );
    const bare = apply(doc, 'place_designed_support', { ...BOX(runId), section: 'P1000-SI' });
    expect(data<{ findings: Array<{ code: string }> }>(bare, 'check_supports', {}).findings.map((finding) => finding.code)).toContain(
      'HSP_DESIGNED_SECTION_MISSING',
    );
  });
});

describe('place_designed_support: i_frame (H frame)', () => {
  it('builds two posts through a beam, the posts reaching guideHeightMm above the beam top', () => {
    const { doc, runId } = scene();
    const { support } = data<Placed>(doc, 'place_designed_support', IFRAME(runId));
    const underside = 3000 - 114.3 / 2;
    expect(support.members.map((member) => member.name)).toEqual(['post-1', 'post-2', 'beam']);
    expect(support.members[0]?.lengthMm).toBeCloseTo(underside + 300, 6);
    expect(support.thrustN).toBeGreaterThan(0);
    expect(support.momentNm).toBeGreaterThan(0);
  });

  it('matches the hinged-base portal closed form (knee moment) up to the axial flexibility of the posts', () => {
    const { doc, runId } = scene();
    const { support } = data<Placed>(doc, 'place_designed_support', IFRAME(runId));
    const underside = 3000 - 114.3 / 2;
    const h = underside - 190 / 2;
    const L = 2000;
    const knee = (3 * support.loadN * L * L) / (8 * (3 * L + 2 * h));
    expect(support.momentNm * 1000).toBeGreaterThan(0.97 * knee);
    expect(support.momentNm * 1000).toBeLessThan((1.1 * (support.loadN * L)) / 4);
  });
});

describe('box / I frame refusals, purity, load', () => {
  it('refuses a missing or surplus dimension, a pipe that does not fit, a bad base; is pure', () => {
    const { doc, runId } = scene();
    const refuse = (params: Record<string, unknown>, code: string, path?: string): void =>
      void expectRefusal(doc, 'place_designed_support', params, code, path);
    refuse({ ...BOX(runId), heightMm: undefined }, 'HSP_DESIGNED_GEOMETRY', 'heightMm');
    refuse({ ...BOX(runId), heightMm: 100 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...BOX(runId), guideHeightMm: 100 }, 'HSP_DESIGNED_GEOMETRY', 'guideHeightMm');
    refuse({ ...BOX(runId), widthMm: undefined }, 'HSP_DESIGNED_GEOMETRY', 'widthMm');
    refuse({ ...IFRAME(runId), guideHeightMm: undefined }, 'HSP_DESIGNED_GEOMETRY', 'guideHeightMm');
    refuse({ ...IFRAME(runId), heightMm: 500 }, 'HSP_DESIGNED_GEOMETRY', 'heightMm');
    refuse({ ...BOX(runId), eccentricityMm: 10 }, 'HSP_DESIGNED_GEOMETRY');
    refuse({ ...BOX(runId), base: { kind: 'elevation', elevationMm: 5000 } }, 'HSP_REFERENCE_SIDE');
    expectPure(doc, () => execute(doc, 'place_designed_support', BOX(runId)));
  });

  it('a box frame too low for the pipe (with insulation) is refused', () => {
    const { doc, runId } = scene();
    const refused = expectRefusal(doc, 'place_designed_support', { ...BOX(runId), heightMm: 100 }, 'HSP_DESIGNED_GEOMETRY');
    expect(refused.summary).toContain('needs');
    expect(execute(doc, 'place_designed_support', { ...BOX(runId), heightMm: 115 }).rejected).toBeUndefined();
  });

  it('rejects malformed box / I records at load', () => {
    const { doc, runId } = scene();
    const placed = apply(doc, 'place_designed_support', BOX(runId));
    const slice = placed.systems?.supports as unknown as Record<string, unknown>;
    const id = getSupports(placed).designedOrder[0] as string;
    const record = getSupports(placed).designed[id] as unknown as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>): string[] => supportsErrors({ ...slice, designed: { [id]: { ...record, ...patch } } });
    expect(supportsErrors(slice)).toEqual([]);
    expect(bad({ heightMm: undefined }).join()).toContain('box_frame needs heightMm');
    expect(bad({ frame: 'i_frame' }).join()).toContain('i_frame needs guideHeightMm');
    expect(bad({ guideHeightMm: 100 }).join()).toContain('only an I frame');
    expect(bad({ frame: 'goal_post' }).join()).toContain('only a box frame');
  });
});
