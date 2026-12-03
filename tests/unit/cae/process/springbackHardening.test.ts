/** PHY-16 §13.7: opt-in linear isotropic hardening of springback_calc / springback_compensation / check_process / fe_springback_report (closed form R_i/R_f = (1 - r)(4u^3 - 3u + 1)). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import {
  effectiveProperties,
  effectiveTangent,
  formedRadius,
  gardinerRatio,
  loadingParameter,
  sensitivity,
  toolRadiusFor,
} from '@cae/process/springback';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { bracket } from '../../aero/sheetmetal/helpers';
import { strengthModel } from '../marginsFixtures';
import { bentStrip } from './feSpringbackFixture';

const SRC = 'test input (not a material claim)';
const E = { value: 72000, unit: 'MPa', source: SRC };
const Y = { value: 300, unit: 'MPa', source: SRC };
const ET = { value: 2, unit: 'GPa', source: SRC };
const BASE = { thickness_mm: 1.6, insideRadius_mm: 4.8, angle_deg: 90, E, yield: Y, stressState: 'uniaxial' };
const calc = (extra: Record<string, unknown> = {}): { inputs: Record<string, unknown> } => ({ inputs: { ...BASE, ...extra } });

interface Row {
  regime: string;
  formedRadius: number | null;
  formedAngleDeg: number | null;
  springbackDeg: number | null;
  closedFormRatio: number | null;
  u: number;
}
interface Calc extends Row {
  method: string;
  reviewReason: string;
  inputs: { tangentModulus?: { value: number; unit: string; source: string } };
  provenance: { formulas: Record<string, string>; sources: string[] };
}

describe('hardening numerics: R_i/R_f = (1 - r)(4u^3 - 3u + 1)', () => {
  it('reduces to 4u^3 - 3u + 1 for E_t = 0 and the general branch agrees at E_t -> 0 to 1e-12', () => {
    for (let i = 1; i <= 49; i += 1) {
      const u = 0.01 * i;
      const Ri = u * 384;
      const epp = formedRadius(Ri, 1.6, 72000, 300);
      expect(Math.abs(Ri / epp - gardinerRatio(u))).toBeLessThan(1e-12);
      expect(Math.abs(Ri / formedRadius(Ri, 1.6, 72000, 300, 1e-300) - gardinerRatio(u))).toBeLessThan(1e-12);
      expect(formedRadius(Ri, 1.6, 72000, 300, 0)).toBe(epp);
    }
  });

  it('the moment-curvature path equals the closed form for r in (0, 0.9), u in (0, 0.5), to 1e-12', () => {
    for (const tangent of [100, 720, 2000, 18000, 64800])
      for (let i = 1; i <= 49; i += 1) {
        const u = 0.01 * i;
        const Ri = u * 384;
        const r = tangent / 72000;
        expect(Math.abs(Ri / formedRadius(Ri, 1.6, 72000, 300, tangent) - gardinerRatio(u, r))).toBeLessThan(1e-12);
      }
  });

  it('limits: r -> 1 springs fully back (R_f -> infinity), elastic bends stay elastic, the ratio is continuous at u = 1/2', () => {
    expect(gardinerRatio(0.5, 0.3)).toBeCloseTo(0, 15);
    expect(formedRadius(300, 1.6, 72000, 300, 70000)).toBeGreaterThan(1e3 * 300);
    expect(formedRadius(192, 1.6, 72000, 300, 2000)).toBe(Infinity);
    expect(formedRadius(191.9, 1.6, 72000, 300, 2000)).toBeLessThan(Infinity);
    const near = formedRadius(191.99999, 1.6, 72000, 300, 2000);
    expect(near).toBeGreaterThan(191.99999);
    expect(near / 191.99999).toBeGreaterThan(1e3);
  });

  it('hardening increases springback: R_f(r) = R_f(0)/(1 - r) at the same R_i', () => {
    const base = formedRadius(20, 1.6, 72000, 300);
    const hard = formedRadius(20, 1.6, 72000, 300, 3600);
    expect(hard / base).toBeCloseTo(1 / (1 - 3600 / 72000), 12);
  });

  it("plane strain tangent: E_t = 0 is exactly 0, uniaxial passes through, and the series form E_t' = E'H'/(E' + H') holds", () => {
    expect(effectiveTangent(72000, 0, 0.33, 'plane_strain')).toBe(0);
    expect(effectiveTangent(72000, 2000, 0.33, 'uniaxial')).toBe(2000);
    expect(effectiveTangent(72000, 2000, null, 'plane_strain')).toBe(2000);
    const H = (72000 * 2000) / 70000;
    const Hp = (4 / 3) * H;
    const Ep = effectiveProperties(72000, 300, 0.33, 'plane_strain').E;
    expect(effectiveTangent(72000, 2000, 0.33, 'plane_strain')).toBeCloseTo((Ep * Hp) / (Ep + Hp), 9);
    expect(effectiveTangent(72000, 2000, 0.5, 'plane_strain')).toBeCloseTo(
      ((4 / 3) * 72000 * (4 / 3) * H) / ((4 / 3) * 72000 + (4 / 3) * H),
      6,
    );
  });

  it('compensation stays monotone: R_f(R_i) is increasing, toolRadiusFor inverts it to 1e-9 and the tool radius is monotone in the target', () => {
    const tangent = 2000;
    let previous = 0;
    for (let i = 1; i <= 120; i += 1) {
      const Rf = formedRadius(i * 1.6, 1.6, 72000, 300, tangent);
      expect(Rf).toBeGreaterThan(previous);
      previous = Rf;
    }
    let tool = 0;
    for (const target of [1, 2, 4.8, 10, 40, 150]) {
      const Ri = toolRadiusFor(target, 1.6, 72000, 300, tangent);
      expect(typeof Ri).toBe('number');
      expect(Ri as number).toBeGreaterThan(tool);
      tool = Ri as number;
      expect(Math.abs(formedRadius(Ri as number, 1.6, 72000, 300, tangent) / target - 1)).toBeLessThan(1e-9);
    }
    expect(toolRadiusFor(1e-12, 1.6, 72000, 300, tangent)).toBe('below_bracket');
    // hardening springs back more: the tool radius for the same target is smaller than the EPP one
    expect(toolRadiusFor(4.8, 1.6, 72000, 300, tangent) as number).toBeLessThan(toolRadiusFor(4.8, 1.6, 72000, 300) as number);
  });

  it('sensitivity to Y at fixed R_i and E_t equals the EPP kappa (the factor 1 - r does not depend on Y)', () => {
    const Ri = 40;
    const h = 1e-6;
    const numeric =
      Math.log(formedRadius(Ri, 1.6, 72000, 300 * (1 + h), 2000) / formedRadius(Ri, 1.6, 72000, 300 * (1 - h), 2000)) /
      Math.log((1 + h) / (1 - h));
    expect(Math.abs(numeric)).toBeCloseTo(sensitivity(loadingParameter(Ri, 1.6, 72000, 300)), 5);
  });
});

describe('springback_calc with tangentModulus', () => {
  it('EPP input is unchanged (no tangent echo, EPP method); E_t = 0 equals it; E_t > 0 follows the closed form with unit conversion', () => {
    const epp = data<Calc>(createEmptyDocument(), 'springback_calc', calc());
    expect(epp.method).toBe('elastic_perfectly_plastic_pure_bending');
    expect(epp.inputs.tangentModulus).toBeUndefined();
    const zero = data<Calc>(createEmptyDocument(), 'springback_calc', calc({ tangentModulus: { ...ET, value: 0 } }));
    expect(zero.formedRadius).toBe(epp.formedRadius);
    expect(zero.method).toBe('linear_isotropic_hardening_pure_bending');
    const row = data<Calc>(createEmptyDocument(), 'springback_calc', calc({ tangentModulus: ET }));
    const r = 2000 / 72000;
    const u = (4.8 * 300) / (72000 * 1.6);
    expect(row.closedFormRatio as number).toBeCloseTo((1 - r) * (4 * u ** 3 - 3 * u + 1), 11);
    expect(4.8 / (row.formedRadius as number) / (row.closedFormRatio as number)).toBeCloseTo(1, 10);
    expect(row.formedRadius as number).toBeGreaterThan(epp.formedRadius as number);
    expect(row.springbackDeg as number).toBeGreaterThan(epp.springbackDeg as number);
    expect(row.inputs.tangentModulus).toMatchObject({ value: 2000, unit: 'MPa', source: SRC });
    expect(row.reviewReason).toContain('hardening');
    expect(row.provenance.formulas['closedForm']).toContain('(1 - r)');
    expect(row.provenance.sources.join(' ')).toContain('§13.7');
  });

  it("plane strain uses E_t' from the equivalent-stress hardening law", () => {
    const nu = { value: 0.33, source: SRC };
    const row = data<Calc>(createEmptyDocument(), 'springback_calc', calc({ stressState: 'plane_strain', nu, tangentModulus: ET }));
    const { E: Ep, Y: Yp } = effectiveProperties(72000, 300, 0.33, 'plane_strain');
    const Etp = effectiveTangent(72000, 2000, 0.33, 'plane_strain');
    expect(row.formedRadius).toBeCloseTo(Number(formedRadius(4.8, 1.6, Ep, Yp, Etp).toPrecision(12)), 9);
  });

  it('is pure and a read-only query', () => {
    const doc = createEmptyDocument();
    const before = structuredClone(doc);
    const result = execute(doc, 'springback_calc', calc({ tangentModulus: ET }));
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(doc).toEqual(before);
  });

  it('refuses E_t < 0, E_t >= E, a blank source, a bad unit and both sources, leaving the document unchanged', () => {
    const doc = createEmptyDocument();
    expectRefusal(doc, 'springback_calc', calc({ tangentModulus: { ...ET, value: -1 } }), 'PRC_TANGENT_MODULUS_INVALID');
    expectRefusal(doc, 'springback_calc', calc({ tangentModulus: { ...ET, value: 72, unit: 'GPa' } }), 'PRC_TANGENT_MODULUS_INVALID');
    expectRefusal(doc, 'springback_calc', calc({ tangentModulus: { ...ET, value: 80, unit: 'GPa' } }), 'PRC_TANGENT_MODULUS_INVALID');
    expectRefusal(
      doc,
      'springback_calc',
      calc({ tangentModulus: { ...ET, source: ' ' } }),
      'PRC_MATERIAL_INPUT_MISSING',
      'inputs.tangentModulus',
    );
    expectRefusal(doc, 'springback_calc', calc({ tangentModulus: { ...ET, unit: 'mm' } }), 'PRC_UNIT_INVALID');
  });
});

const recordDoc = (withTangent: boolean, basis = 'company'): CadDocument => {
  let doc = apply(createEmptyDocument(), 'create_material', {
    name: 'alloy',
    density: 0.0028,
    color: '#999999',
    metalness: 1,
    roughness: 0.4,
  });
  const properties: [string, number, string][] = [
    ['E', 72000, 'MPa'],
    ['Fty', 300, 'MPa'],
    ...(withTangent ? ([['Et', 2000, 'MPa']] as [string, number, string][]) : []),
  ];
  for (const [property, value, unit] of properties)
    doc = apply(doc, 'define_property_model', {
      material: 'alloy',
      model: {
        ...strengthModel(property, value, {
          basis,
          source: { citation: 'synthetic test fixture', locator: 'tests/unit/cae/process' },
          variables: [],
          validity: [],
        }),
        unit,
      },
    });
  return doc;
};

describe('tangent modulus from an 08 record', () => {
  const material = { recordId: 'alloy', yieldProperty: 'Fty', tangentProperty: 'Et' };
  const { E: _e, yield: _y, ...noEY } = BASE;

  it('reads E_t like E and yield, echoes the source, and matches the explicit value; unverified basis is flagged', () => {
    const doc = recordDoc(true);
    const fromRecord = data<Calc>(doc, 'springback_calc', { inputs: { ...noEY, material } });
    const explicit = data<Calc>(createEmptyDocument(), 'springback_calc', calc({ tangentModulus: ET }));
    expect(fromRecord.formedRadius).toBe(explicit.formedRadius);
    expect(fromRecord.inputs.tangentModulus?.source).toContain('alloy Et');
    const typical = data<{ unverified: boolean; unverifiedReasons: string[] }>(recordDoc(true, 'typical'), 'springback_calc', {
      inputs: { ...noEY, material },
    });
    expect(typical.unverified).toBe(true);
    expect(typical.unverifiedReasons.join(' ')).toContain('alloy Et is unverified');
  });

  it('refuses a record without the tangent property and a record property together with an explicit value', () => {
    expectRefusal(
      recordDoc(false),
      'springback_calc',
      { inputs: { ...noEY, material } },
      'PRC_MATERIAL_INPUT_MISSING',
      'inputs.tangentModulus',
    );
    expectRefusal(recordDoc(true), 'springback_calc', { inputs: { ...noEY, material, tangentModulus: ET } }, 'PRC_TANGENT_MODULUS_INVALID');
  });
});

describe('springback_compensation and check_process with tangentModulus', () => {
  const material = { thickness_mm: 1.6, E, yield: Y, tangentModulus: ET };
  const targets = [{ formedRadius_mm: 4.8, formedAngle_deg: 90 }];

  it('solves the tool radius so that the forward check reproduces the target to 1e-9, a smaller tool radius and a larger overbend than the EPP sheet, and leaves EPP rows byte-identical', () => {
    const doc = createEmptyDocument();
    const hard = data<{ rows: Record<string, number>[]; method: string; inputs: Record<string, unknown> }>(doc, 'springback_compensation', {
      targets,
      material,
      stressState: 'uniaxial',
    });
    const epp = data<{ rows: Record<string, number>[]; method: string }>(doc, 'springback_compensation', {
      targets,
      material: { thickness_mm: 1.6, E, yield: Y },
      stressState: 'uniaxial',
    });
    expect(hard.method).toBe('linear_isotropic_hardening_pure_bending');
    expect(epp.method).toBe('elastic_perfectly_plastic_pure_bending');
    expect(Math.abs((hard.rows[0]?.['formedRadius'] as number) / 4.8 - 1)).toBeLessThan(1e-9);
    expect(Math.abs((hard.rows[0]?.['formedAngleDeg'] as number) / 90 - 1)).toBeLessThan(1e-9);
    expect(hard.rows[0]?.['toolRadius'] as number).toBeLessThan(epp.rows[0]?.['toolRadius'] as number);
    expect(hard.rows[0]?.['overbendDeg'] as number).toBeGreaterThan(epp.rows[0]?.['overbendDeg'] as number);
    expect(hard.inputs['tangentModulus']).toMatchObject({ value: 2000 });
    expect(epp.rows[0]?.['toolRadius']).toBeCloseTo(4.62653839002, 9);
  });

  it('check_process rows use the hardening law (larger R_f than the EPP rows) and echo the tangent', () => {
    const built = bracket();
    const sheet = { thickness_mm: 1.6, E, yield: Y };
    const epp = data<{ rows: Row[] }>(built.doc, 'check_process', { id: built.part, material: sheet, stressState: 'uniaxial' });
    const hard = data<{ rows: Row[]; method: string; inputs: { tangentModulus?: unknown } }>(built.doc, 'check_process', {
      id: built.part,
      material: { ...sheet, tangentModulus: ET },
      stressState: 'uniaxial',
    });
    expect(hard.method).toBe('linear_isotropic_hardening_pure_bending');
    expect(hard.inputs.tangentModulus).toBeDefined();
    expect(hard.rows[0]?.formedRadius as number).toBeGreaterThan(epp.rows[0]?.formedRadius as number);
  });
});

describe('fe_springback_report closedForm with tangentModulus', () => {
  it('evaluates the hardening closed form at the fitted radius', () => {
    const strip = bentStrip({ formedRadius: 4, releasedRadius: 6 });
    const closedForm = {
      thickness_mm: 1,
      E: { value: 210, unit: 'GPa', source: SRC },
      yield: { value: 250, unit: 'MPa', source: SRC },
      stressState: 'uniaxial',
    };
    const ask = (extra: Record<string, unknown>): ReturnType<typeof execute> =>
      execute(
        strip.doc,
        'fe_springback_report',
        {
          analysisId: strip.analysisId,
          formStep: strip.formStep,
          releaseStep: strip.releaseStep,
          fibre: { from: [0, 0.5, 0], to: [2, 0.5, 0], tolerance: 1e-6 },
          closedForm: { ...closedForm, ...extra },
        },
        strip.ctx,
      );
    const epp = ask({}).data as { closedForm: Record<string, unknown>; reviewReason: string };
    expect(epp.closedForm['effectiveTangent']).toBeUndefined();
    expect(epp.closedForm['method']).toBeUndefined();
    const hard = ask({ tangentModulus: { value: 4.2, unit: 'GPa', source: SRC } }).data as {
      closedForm: { releasedRadius: number; closedFormRatio: number; effectiveTangent: number; method: string; formula: string };
      reviewReason: string;
    };
    const r = 4200 / 210000;
    const u = (4 * 250) / 210000;
    expect(hard.closedForm.closedFormRatio).toBeCloseTo((1 - r) * (4 * u ** 3 - 3 * u + 1), 9);
    expect(hard.closedForm.releasedRadius).toBeCloseTo(4 / hard.closedForm.closedFormRatio, 8);
    expect(hard.closedForm.effectiveTangent).toBe(4200);
    expect(hard.closedForm.method).toBe('linear_isotropic_hardening_pure_bending');
    expect(hard.closedForm.formula).toContain('(1 - r)');
    expect(hard.reviewReason).toContain('hardening');
    const refused = ask({ tangentModulus: { value: 300, unit: 'GPa', source: SRC } });
    expect(refused.rejected).toBe(true);
    expect(refused.summary).toContain('PRC_TANGENT_MODULUS_INVALID');
  });
});

describe('optional tangent modulus refusals, table-driven through the four commands', () => {
  const built = bracket();
  const strip = bentStrip({ formedRadius: 4, releasedRadius: 6 });
  const sheet = { thickness_mm: 1.6, E, yield: Y };
  const closedForm = {
    thickness_mm: 1,
    E: { value: 210, unit: 'GPa', source: SRC },
    yield: { value: 250, unit: 'MPa', source: SRC },
    stressState: 'uniaxial',
  };
  const targets = [{ formedRadius_mm: 4.8, formedAngle_deg: 90 }];
  type Extra = Record<string, unknown>;
  const commands: { name: string; doc: CadDocument; build: (extra: Extra) => unknown; prefix: string }[] = [
    { name: 'springback_calc', doc: createEmptyDocument(), build: (extra) => calc(extra), prefix: 'inputs.' },
    {
      name: 'springback_compensation',
      doc: createEmptyDocument(),
      build: (extra) => ({ targets, material: { ...sheet, ...extra }, stressState: 'uniaxial' }),
      prefix: 'material.',
    },
    {
      name: 'check_process',
      doc: built.doc,
      build: (extra) => ({ id: built.part, material: { ...sheet, ...extra }, stressState: 'uniaxial' }),
      prefix: 'material.',
    },
    {
      name: 'fe_springback_report',
      doc: strip.doc,
      build: (extra) => ({
        analysisId: strip.analysisId,
        formStep: strip.formStep,
        releaseStep: strip.releaseStep,
        fibre: { from: [0, 0.5, 0], to: [2, 0.5, 0], tolerance: 1e-6 },
        closedForm: { ...closedForm, ...extra },
      }),
      prefix: 'closedForm.',
    },
  ];
  const cases: [string, Record<string, unknown>, string][] = [
    ['negative', { tangentModulus: { value: -1, unit: 'MPa', source: SRC } }, 'PRC_TANGENT_MODULUS_INVALID'],
    ['E_t >= E', { tangentModulus: { value: 1000, unit: 'GPa', source: SRC } }, 'PRC_TANGENT_MODULUS_INVALID'],
    ['blank source', { tangentModulus: { value: 1, unit: 'GPa', source: '  ' } }, 'PRC_MATERIAL_INPUT_MISSING'],
    ['bad unit', { tangentModulus: { value: 1, unit: 'mm', source: SRC } }, 'PRC_UNIT_INVALID'],
  ];
  for (const command of commands)
    for (const [label, extra, code] of cases)
      it(`${command.name}: tangentModulus ${label} -> ${code}, document unchanged`, () => {
        const result = expectRefusal(command.doc, command.name, command.build(extra), code);
        expect(result.document).toBe(command.doc);
        expect(result.affected).toEqual([]);
      });

  for (const command of commands.filter((entry) => entry.prefix === 'material.'))
    it(`${command.name}: tangentProperty without recordId is refused, not read as elastic-perfectly plastic`, () => {
      expectRefusal(
        command.doc,
        command.name,
        command.build({ tangentProperty: 'Et' }),
        'PRC_TANGENT_MODULUS_INVALID',
        'material.tangentProperty',
      );
    });
});

describe('record tangent against the record j2 linear law', () => {
  const noEY = { thickness_mm: 1.6, insideRadius_mm: 4.8, angle_deg: 90, stressState: 'uniaxial' };
  const material = { recordId: 'alloy', yieldProperty: 'Fty', tangentProperty: 'Et' };
  const withLaw = (modulus: number, kind: 'tangent' | 'plastic'): CadDocument =>
    apply(recordDoc(true), 'add_material_model', {
      material: 'alloy',
      id: 'j2',
      model: {
        kind: 'j2_plasticity',
        isotropic: {
          kind: 'linear',
          yieldStress: { value: 300, unit: 'MPa' },
          modulus: { value: modulus, unit: 'MPa' },
          modulusKind: kind,
        },
        kinematic: { kind: 'none' },
      },
      basis: 'company',
      source: { citation: 'synthetic test fixture' },
      validity: [
        { variable: 'T', unit: 'K', data: [293, 293] },
        { variable: 'equivalentPlasticStrain', unit: '1', data: [0, 0.2] },
      ],
    });

  it('flags a record whose j2 law has another E_t as unverified with the reason, and stays silent when they agree', () => {
    const differs = data<{ unverified: boolean; unverifiedReasons: string[] }>(withLaw(3500, 'tangent'), 'springback_calc', {
      inputs: { ...noEY, material },
    });
    expect(differs.unverified).toBe(true);
    expect(differs.unverifiedReasons.join(' ')).toContain('differs from the j2 linear hardening law');
    const same = data<{ unverified: boolean }>(withLaw(2000, 'tangent'), 'springback_calc', { inputs: { ...noEY, material } });
    expect(same.unverified).toBe(false);
    const plastic = (72000 * 2000) / 70000;
    expect(
      data<{ unverified: boolean }>(withLaw(plastic, 'plastic'), 'springback_calc', { inputs: { ...noEY, material } }).unverified,
    ).toBe(false);
  });
});
