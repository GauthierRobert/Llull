/** PHY-16 M3 fe_springback_report: circle fits of the formed and released fibre of a solved form + release case, closed-form comparison, refusals, purity. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { fibreNodes } from '@cae/process/feSpringback';
import { effectiveProperties, formedRadius } from '@cae/process/springback';
import { bentStrip, type BentStrip } from './feSpringbackFixture';

const SOURCE = 'test input (not a material claim)';
const FIBRE = { from: [0, 0.5, 0], to: [2, 0.5, 0], tolerance: 1e-6 };
const MATERIAL = {
  thickness_mm: 1,
  E: { value: 210, unit: 'GPa', source: SOURCE },
  yield: { value: 250, unit: 'MPa', source: SOURCE },
  stressState: 'uniaxial',
};
const LOAD = { kind: 'load', initialIncrement: 0.1, minIncrement: 0.001, maxIncrement: 0.25, maxIncrements: 50 };

const params = (strip: BentStrip, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  analysisId: strip.analysisId,
  formStep: strip.formStep,
  releaseStep: strip.releaseStep,
  fibre: FIBRE,
  ...extra,
});

const ask = (strip: BentStrip, extra: Record<string, unknown> = {}, ctx: ExecutionContext = strip.ctx): ReturnType<typeof execute> =>
  execute(strip.doc, 'fe_springback_report', params(strip, extra), ctx);

interface Fit {
  readonly radius: number | null;
  readonly angleDeg: number;
  readonly centre: number[];
  readonly residualRelative: number;
}
interface Item {
  readonly code: string;
  readonly message: string;
}
interface Closed {
  readonly releasedRadius: number | null;
  readonly radiusDifference: number | null;
  readonly regime: string;
  readonly u: number;
  readonly closedFormRatio: number;
  readonly releasedAngleDeg: number;
  readonly effectiveE: number;
  readonly inputs: { readonly E: { readonly source: string }; readonly nu: { readonly value: number } };
}
interface AirBend {
  readonly model: string;
  readonly regime: string;
  readonly loadedRadius: number;
  readonly loadedAngleDeg: number;
  readonly releasedRadius: number | null;
  readonly releasedAngleDeg: number;
  readonly radiusDifference: number | null;
  readonly peakMoment: number;
  readonly plasticMomentFraction: number;
}
interface Data {
  readonly lengthUnit: string;
  readonly fibre: { readonly nodes: number; readonly from: number[]; readonly to: number[]; readonly tolerance: number };
  readonly plane: { readonly normal: number[]; readonly source: string };
  readonly formed: Fit;
  readonly released: Fit;
  readonly springbackDeg: number;
  readonly radiusRatio: number | null;
  /** null without a closedForm request. */
  readonly closedForm: Closed;
  readonly closedFormAirBend: AirBend;
  readonly items: Item[];
  readonly reviewRequired: boolean;
  readonly unverified: boolean;
}
const dataOf = (result: ReturnType<typeof execute>): Data => {
  expect(result.rejected, result.summary).not.toBe(true);
  expect(result.affected).toEqual([]);
  return result.data as unknown as Data;
};

const refusedWith = (result: ReturnType<typeof execute>, doc: CadDocument, code: string): void => {
  expect(result.rejected, result.summary).toBe(true);
  expect(result.error?.code).toBe(code);
  expect(result.document).toBe(doc);
  expect(result.affected).toEqual([]);
};

describe('fe_springback_report', () => {
  it('fits the formed and released circles (to 1e-9) and reports the springback angle and radius ratio', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const data = dataOf(ask(strip));
    expect(data.lengthUnit).toBe('mm');
    expect(data.fibre.nodes).toBe(9);
    expect(data.plane).toEqual({ normal: [0, 0, 1], source: `rotation axis of step '${strip.formStep}'` });
    expect(data.formed.radius).toBeCloseTo(4, 9);
    expect(data.released.radius).toBeCloseTo(6.8, 9);
    expect(data.formed.angleDeg).toBeCloseTo((2 / 4) * (180 / Math.PI), 9);
    expect(data.released.angleDeg).toBeCloseTo((2 / 6.8) * (180 / Math.PI), 9);
    expect(data.formed.centre[0]).toBeCloseTo(0, 9);
    expect(data.formed.centre[1]).toBeCloseTo(4.5, 9);
    expect(data.formed.residualRelative).toBeLessThan(1e-9);
    expect(data.springbackDeg).toBeCloseTo(((2 / 4 - 2 / 6.8) * 180) / Math.PI, 9);
    expect(data.radiusRatio).toBeCloseTo(4 / 6.8, 9);
    expect(data.closedForm).toBeNull();
    expect(data.items).toEqual([]);
    expect(data.reviewRequired).toBe(true);
    expect(data.unverified).toBe(false);
    const result = ask(strip);
    expect(result.summary).toContain('formed R 4 mm');
    expect(result.summary).toContain('Not approved: review required.');
  });

  it('compares with the closed form of springback.ts at the fitted formed radius', () => {
    const { E, Y } = effectiveProperties(210000, 250, null, 'uniaxial');
    const closed = formedRadius(4, 1, E, Y);
    const strip = bentStrip({ formedRadius: 4, releasedRadius: closed * 1.02 });
    const data = dataOf(ask(strip, { closedForm: MATERIAL }));
    expect(data.closedForm.releasedRadius).toBeCloseTo(closed, 9);
    expect(data.closedForm.radiusDifference).toBeCloseTo(0.02, 9);
    expect(data.closedForm.regime).toBe('plastic');
    expect(data.closedForm.u).toBeCloseTo((4 * 250) / 210000, 11);
    expect(data.closedForm.closedFormRatio).toBeCloseTo(4 / closed, 9);
    expect(data.closedForm.releasedAngleDeg).toBeCloseTo((data.formed.angleDeg * 4) / closed, 9);
    expect(data.closedForm.inputs.E.source).toBe(SOURCE);
    expect(ask(strip, { closedForm: MATERIAL }).summary).toContain('closed form R_f');
  });

  it('uses the plane-strain effective modulus and yield and needs nu', () => {
    const plane = { ...MATERIAL, stressState: 'plane_strain', nu: { value: 0.3, source: SOURCE } };
    const { E, Y } = effectiveProperties(210000, 250, 0.3, 'plane_strain');
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 5 });
    const data = dataOf(ask(strip, { closedForm: plane }));
    expect(data.closedForm.releasedRadius).toBeCloseTo(formedRadius(4, 1, E, Y), 9);
    expect(data.closedForm.effectiveE).toBeCloseTo(E, 6);
    expect(data.closedForm.inputs.nu.value).toBe(0.3);
    refusedWith(ask(strip, { closedForm: { ...MATERIAL, stressState: 'plane_strain' } }), strip.doc, 'PRC_POISSON_MISSING');
    expect(data.items).toEqual([]);
  });

  it('warns PRC_BEND_ELASTIC when the closed form does not yield', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 4 });
    const elastic = { ...MATERIAL, yield: { value: 1e6, unit: 'MPa', source: SOURCE } };
    const data = dataOf(ask(strip, { closedForm: elastic }));
    expect(data.closedForm.regime).toBe('elastic');
    expect(data.closedForm.releasedRadius).toBeNull();
    expect(data.closedForm.radiusDifference).toBeNull();
    expect(data.items.map((item: Item) => item.code)).toEqual(['PRC_BEND_ELASTIC']);
  });

  it('warns when the fibre is not a circle and when the case runs without nlgeom', () => {
    const kinked = dataOf(ask(bentStrip({ formedRadius: 4, releasedRadius: 6.8, kink: 1 })));
    expect(kinked.items.map((item: Item) => item.code)).toEqual(['PRC_FE_SPRINGBACK_FIT_RESIDUAL']);
    expect(kinked.items[0]?.message).toContain('released');
    const small = dataOf(ask(bentStrip({ formedRadius: 4, releasedRadius: 6.8, nlgeom: false })));
    expect(small.items.map((item: Item) => item.code)).toEqual(['PRC_FE_SPRINGBACK_NLGEOM_OFF']);
  });

  it('takes the plane normal from planeNormal when the form step is not a rotation step', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8, formControl: LOAD });
    refusedWith(ask(strip), strip.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    const data = dataOf(ask(strip, { planeNormal: [0, 0, 2] }));
    expect(data.plane.source).toBe('planeNormal');
    expect(data.formed.radius).toBeCloseTo(4, 9);
  });

  it('refuses bad inputs without changing the document', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const invalid = 'PRC_FE_SPRINGBACK_INPUT_INVALID';
    refusedWith(ask(strip, { analysisId: 'nope' }), strip.doc, 'FEA_ANALYSIS_NOT_FOUND');
    refusedWith(ask(strip, { formStep: 'nope' }), strip.doc, invalid);
    refusedWith(ask(strip, { releaseStep: 'nope' }), strip.doc, invalid);
    refusedWith(ask(strip, { formStep: strip.releaseStep, releaseStep: strip.formStep }), strip.doc, invalid);
    refusedWith(ask(strip, { releaseStep: strip.formStep }), strip.doc, invalid);
    refusedWith(ask(strip, { fibre: { ...FIBRE, to: FIBRE.from } }), strip.doc, invalid);
    refusedWith(ask(strip, { fibre: { ...FIBRE, tolerance: 0 } }), strip.doc, invalid);
    refusedWith(ask(strip, { fibre: { from: [0, 0.5, 0], to: [0.3, 0.5, 0], tolerance: 1e-6 } }), strip.doc, invalid);
    refusedWith(ask(strip, { planeNormal: [0, 0, 0] }), strip.doc, invalid);
    refusedWith(ask(strip, { closedForm: { ...MATERIAL, thickness_mm: 0 } }), strip.doc, invalid);
    refusedWith(ask(strip, { closedForm: { thickness_mm: 1, stressState: 'uniaxial' } }), strip.doc, 'PRC_MATERIAL_INPUT_MISSING');
    refusedWith(
      ask(strip, { closedForm: { ...MATERIAL, E: { value: 210, unit: 'furlong', source: SOURCE } } }),
      strip.doc,
      'PRC_UNIT_INVALID',
    );
  });

  it('refuses a release that is still a rotation, a case of another type and a case without results', () => {
    const rotation = {
      ...LOAD,
      kind: 'rotation',
      target: { entityId: 'x', facesNear: [[2, 0.5, 0.5]] },
      axisPoint: [0, 0, 0],
      axis: [0, 0, 1],
      angleDeg: 10,
    };
    const base = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const strip = bentStrip({
      formedRadius: 4,
      releasedRadius: 6.8,
      releaseControl: { ...rotation, target: { entityId: base.boxId, facesNear: [[2, 0.5, 0.5]] } },
    });
    refusedWith(ask(strip), strip.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    expect(ask(strip).summary).toContain('still prescribes a rotation');
    const bar = execute(base.doc, 'create_analysis', { name: 'static one', analysisType: 'static' });
    expect(bar.rejected, bar.summary).not.toBe(true);
    const other = { ...base, doc: bar.document };
    refusedWith(ask(other, { analysisId: bar.document.analysis?.caseOrder.at(-1) }), other.doc, 'NLS_CASE_NOT_NONLINEAR');
    const noStore: ExecutionContext = { ...base.ctx, feaArtifacts: null };
    refusedWith(ask(base, {}, noStore), base.doc, 'PRC_RESULTS_MISSING');
  });

  it('refuses a step without a stored increment, a missing displacement and a straight fibre', () => {
    const noRelease = bentStrip({ formedRadius: 4, releasedRadius: 6.8, withoutRelease: true });
    refusedWith(ask(noRelease), noRelease.doc, 'PRC_RESULTS_MISSING');
    const dropped = bentStrip({ formedRadius: 4, releasedRadius: 6.8, dropNode: 12 });
    const result = ask(dropped);
    refusedWith(result, dropped.doc, 'PRC_FE_SPRINGBACK_FIT_FAILED');
    expect(result.summary).toContain('no displacement at node(s) 12');
    const straight = bentStrip({ formedRadius: Number.POSITIVE_INFINITY, releasedRadius: 6.8 });
    const flat = ask(straight);
    refusedWith(flat, straight.doc, 'PRC_FE_SPRINGBACK_FIT_FAILED');
    expect(flat.summary).toContain('formed fibre is straight');
  });

  it('reports a fully elastic release (straight fibre) as radius null, angle 0 and a warning, not a failure', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: Number.POSITIVE_INFINITY });
    const data = dataOf(ask(strip, { closedForm: MATERIAL }));
    expect(data.released.radius).toBeNull();
    expect(data.released.angleDeg).toBe(0);
    expect(data.springbackDeg).toBeCloseTo(data.formed.angleDeg, 9);
    expect(data.radiusRatio).toBeNull();
    expect(data.closedForm.radiusDifference).toBeNull();
    expect(data.items.map((item: Item) => item.code)).toContain('PRC_FE_SPRINGBACK_RELEASED_STRAIGHT');
    expect(ask(strip).summary).toContain('released straight');
  });

  it('refuses a release step that is not load control', () => {
    const base = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const displacement = {
      ...LOAD,
      kind: 'displacement',
      target: { entityId: base.boxId, facesNear: [[2, 0.5, 0.5]] },
      dof: 'ux',
      value: 0,
    };
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8, releaseControl: displacement });
    refusedWith(ask(strip), strip.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    expect(ask(strip).summary).toContain('must be load control');
  });

  it('reports the fibre segment in mm whatever the document unit', () => {
    const data = dataOf(ask(bentStrip({ formedRadius: 4, releasedRadius: 6.8 })));
    expect(data.fibre).toMatchObject({ from: [0, 0.5, 0], to: [2, 0.5, 0], tolerance: 1e-6 });
    const cm = bentStrip({ formedRadius: 4, releasedRadius: 6.8, units: 'cm' });
    const inCm = dataOf(ask(cm, { fibre: { from: [0, 0.05, 0], to: [0.2, 0.05, 0], tolerance: 1e-7 } }));
    expect(inCm.fibre.from).toEqual([0, 0.5, 0]);
    expect(inCm.fibre.to.map((value) => Number(value.toFixed(9)))).toEqual([2, 0.5, 0]);
    expect(inCm.fibre.tolerance).toBeCloseTo(1e-6, 12);
    expect(inCm.formed.radius).toBeCloseTo(4, 9);
  });

  it('judges the closed-form stress state against plane parts only', () => {
    const plane = { ...MATERIAL, stressState: 'plane_strain', nu: { value: 0.3, source: SOURCE } };
    const solid = dataOf(ask(bentStrip({ formedRadius: 4, releasedRadius: 6.8 }), { closedForm: plane }));
    expect(solid.items).toEqual([]);
    const strain = bentStrip({ formedRadius: 4, releasedRadius: 6.8, partKind: 'plane_strain' });
    expect(dataOf(ask(strain, { closedForm: plane })).items).toEqual([]);
    expect(dataOf(ask(strain, { closedForm: MATERIAL })).items.map((item: Item) => item.code)).toEqual([
      'PRC_FE_SPRINGBACK_STATE_MISMATCH',
    ]);
    const stress = bentStrip({ formedRadius: 4, releasedRadius: 6.8, partKind: 'plane_stress' });
    expect(dataOf(ask(stress, { closedForm: MATERIAL })).items).toEqual([]);
    expect(dataOf(ask(stress, { closedForm: plane })).items.map((item: Item) => item.code)).toEqual(['PRC_FE_SPRINGBACK_STATE_MISMATCH']);
  });

  it('refuses a drive step between the form and the release step', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const nonlinear = strip.doc.analysis?.cases[strip.analysisId]?.nonlinear;
    const formControl = nonlinear?.steps[strip.formStep]?.control;
    if (formControl === undefined) throw new Error('no form control');
    const between = execute(strip.doc, 'add_analysis_step', {
      analysisId: strip.analysisId,
      name: 'more',
      multipliers: {},
      control: formControl,
    });
    expect(between.rejected, between.summary).not.toBe(true);
    const doc = execute(between.document, 'delete_analysis_step', { analysisId: strip.analysisId, stepId: strip.releaseStep }).document;
    const reAdded = execute(doc, 'add_analysis_step', { analysisId: strip.analysisId, name: 'release', multipliers: {}, control: LOAD });
    const rotated = { ...strip, doc: reAdded.document, releaseStep: reAdded.affected[0] ?? '' };
    // form, a second rotation step, then the release: the second rotation sits strictly between formStep (the first) and releaseStep
    refusedWith(ask(rotated), rotated.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    expect(ask(rotated).summary).toContain('between formStep and releaseStep');
  });

  it('reads a punch stroke released by removing the tool contact (activeSteps), and names the removed and the kept pairs', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8, tools: { punchActiveInRelease: false, dieActiveInRelease: false } });
    const data = dataOf(ask(strip, { planeNormal: [0, 0, 1] }));
    const tool = (data as unknown as { toolContact: { removed: { name: string }[]; kept: unknown[] } }).toolContact;
    expect(tool.removed.map((pair) => pair.name)).toEqual(['strip-punch', 'strip-die']);
    expect(tool.kept).toEqual([]);
    expect(data.items).toEqual([]);
    expect(data.formed.radius).toBeCloseTo(4, 9);
    expect(ask(strip, { planeNormal: [0, 0, 1] }).summary).toContain('2 tool contact pair(s) removed');
    refusedWith(ask(strip), strip.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
  });

  it('warns PRC_FE_SPRINGBACK_CONTACT_KEPT for a die left in contact, and refuses a punch (driven part) left in contact', () => {
    const die = bentStrip({ formedRadius: 4, releasedRadius: 6.8, tools: { punchActiveInRelease: false, dieActiveInRelease: true } });
    const kept = dataOf(ask(die, { planeNormal: [0, 0, 1] }));
    expect(kept.items.map((item: Item) => item.code)).toEqual(['PRC_FE_SPRINGBACK_CONTACT_KEPT']);
    expect((kept as unknown as { toolContact: { kept: unknown[] } }).toolContact.kept).toHaveLength(1);
    const punch = bentStrip({ formedRadius: 4, releasedRadius: 6.8, tools: { punchActiveInRelease: true, dieActiveInRelease: false } });
    const refused = ask(punch, { planeNormal: [0, 0, 1] });
    refusedWith(refused, punch.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    expect(refused.summary).toContain('still active in releaseStep');
    expect(refused.summary).toContain('strip-punch');
    const loaded = bentStrip({
      formedRadius: 4,
      releasedRadius: 6.8,
      tools: { punchActiveInRelease: true, dieActiveInRelease: false, drive: 'load' },
    });
    refusedWith(ask(loaded, { planeNormal: [0, 0, 1] }), loaded.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    const unloaded = bentStrip({
      formedRadius: 4,
      releasedRadius: 6.8,
      tools: { punchActiveInRelease: false, dieActiveInRelease: false, drive: 'load' },
    });
    expect(dataOf(ask(unloaded, { planeNormal: [0, 0, 1] })).items).toEqual([]);
  });

  it('judges a rotated strip by its other side: a die or mandrel kept in the release is a warning, a punch held by a constraint is refused', () => {
    const rotated = bentStrip({
      formedRadius: 4,
      releasedRadius: 6.8,
      tools: { punchActiveInRelease: false, dieActiveInRelease: true, drive: 'rotation' },
    });
    const warned = dataOf(ask(rotated));
    expect(warned.items.map((item: Item) => item.code)).toEqual(['PRC_FE_SPRINGBACK_CONTACT_KEPT']);
    expect((warned as unknown as { toolContact: { removed: unknown[] } }).toolContact.removed).toHaveLength(1);
    const held = bentStrip({
      formedRadius: 4,
      releasedRadius: 6.8,
      tools: { punchActiveInRelease: true, dieActiveInRelease: false, drive: 'constraint' },
    });
    const refused = ask(held, { planeNormal: [0, 0, 1] });
    refusedWith(refused, held.doc, 'PRC_FE_SPRINGBACK_INPUT_INVALID');
    expect(refused.summary).toContain('strip-punch');
  });

  it('adds the air-bend closed form (fibre-averaged) as data.closedFormAirBend and leaves the local closedForm unchanged', () => {
    const strip = bentStrip({ formedRadius: 300, releasedRadius: 700 });
    const local = dataOf(ask(strip, { closedForm: MATERIAL }));
    const both = dataOf(ask(strip, { closedForm: { ...MATERIAL, airBend: { punchToSupport_mm: 30, fibreStartFromPunch_mm: 0 } } }));
    expect(both.closedForm).toEqual(local.closedForm);
    expect('closedFormAirBend' in local).toBe(false);
    const air = both.closedFormAirBend;
    expect(air.regime).toBe('plastic');
    expect(air.model).toBe('three_point_air_bend_fibre_averaged');
    expect(Math.abs(air.loadedRadius / 300 - 1)).toBeLessThan(1e-6);
    expect(air.releasedRadius).toBeGreaterThan(300);
    expect(air.releasedAngleDeg).toBeLessThan(air.loadedAngleDeg);
    expect(air.radiusDifference).toBeCloseTo(700 / (air.releasedRadius ?? 1) - 1, 9);
    expect(air.peakMoment).toBeGreaterThan(0);
    expect(air.plasticMomentFraction).toBeGreaterThan(0.6);
    expect(air.plasticMomentFraction).toBeLessThan(1);
    expect(ask(strip, { closedForm: { ...MATERIAL, airBend: { punchToSupport_mm: 30, fibreStartFromPunch_mm: 0 } } }).summary).toContain(
      'air-bend closed form R_f',
    );
  });

  it('air bend: an elastic formed fibre and a fibre tighter than the beam reaches are warnings with null released values; bad geometry is refused', () => {
    const air = { punchToSupport_mm: 30, fibreStartFromPunch_mm: 0 };
    const elastic = bentStrip({ formedRadius: 2000, releasedRadius: 2100 });
    const data = dataOf(ask(elastic, { closedForm: { ...MATERIAL, airBend: air } }));
    expect(data.closedFormAirBend.regime).toBe('elastic');
    expect(data.closedFormAirBend.releasedRadius).toBeNull();
    expect(data.items.map((item) => item.code)).toContain('PRC_FE_SPRINGBACK_AIR_BEND_ELASTIC');
    const tight = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const unreachable = dataOf(ask(tight, { closedForm: { ...MATERIAL, airBend: air } }));
    expect(unreachable.closedFormAirBend.regime).toBe('unreachable');
    expect(unreachable.closedFormAirBend.releasedRadius).toBeNull();
    expect(unreachable.closedForm.regime).toBe('plastic');
    expect(unreachable.formed.radius).toBeCloseTo(4, 9);
    expect(unreachable.items.map((item) => item.code)).toContain('PRC_FE_SPRINGBACK_AIR_BEND_UNREACHABLE');
    for (const bad of [
      { punchToSupport_mm: 1, fibreStartFromPunch_mm: 0 },
      { punchToSupport_mm: 0, fibreStartFromPunch_mm: 0 },
      { punchToSupport_mm: 30, fibreStartFromPunch_mm: -1 },
      { punchToSupport_mm: 30, fibreStartFromPunch_mm: 29 },
    ])
      refusedWith(ask(tight, { closedForm: { ...MATERIAL, airBend: bad } }), tight.doc, 'PRC_FE_SPRINGBACK_AIR_BEND_INPUT_INVALID');
  });

  it('is pure and deterministic', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6.8 });
    const before = JSON.stringify(strip.doc);
    const first = ask(strip, { closedForm: MATERIAL });
    expect(JSON.stringify(strip.doc)).toBe(before);
    expect(first.document).toBe(strip.doc);
    expect(JSON.stringify(ask(strip, { closedForm: MATERIAL }).data)).toBe(JSON.stringify(first.data));
  });
});

describe('fibreNodes', () => {
  it('orders the nodes along the segment (ties by id), keeps the ones within tolerance of its ends and drops the rest', () => {
    const mesh = bentStrip({ formedRadius: 4, releasedRadius: 6.8 }).mesh;
    expect(fibreNodes(mesh, [0, 0.5, 0], [2, 0.5, 0], 1e-6).nodes).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
    expect(fibreNodes(mesh, [-0.01, 0.5, 0], [1.01, 0.5, 0], 0.02).nodes).toEqual([10, 11, 12, 13, 14]);
    const both = fibreNodes(mesh, [0, 0.5, 0], [2, 0.5, 0], 0.6).nodes;
    expect(both.slice(0, 3)).toEqual([1, 10, 19]);
    expect(fibreNodes(mesh, [0, 0.5, 0], [2, 0.5, 0], 1e-6).nodes).not.toContain(1);
  });
});
