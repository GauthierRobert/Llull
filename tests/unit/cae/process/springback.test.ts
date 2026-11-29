/** PHY-16 PRC M1: springback_calc, springback_compensation, check_process against the validation pack (VC-PRC-10 / 20 / 50 / 51 / 53) and refusals. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { effectiveProperties, formedRadius, gardinerRatio, loadingParameter, sensitivity, toolRadiusFor } from '@cae/process/springback';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { bracket } from '../../aero/sheetmetal/helpers';
import { plate } from '../../aero/sheetmetal/plates';
import { strengthModel } from '../marginsFixtures';

const VALIDATION = resolve(__dirname, '../../../../docs/physics/16-process-physics/validation');
const readJson = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(resolve(VALIDATION, name), 'utf8')) as Record<string, unknown>;
const readCsv = (name: string): string[][] =>
  readFileSync(resolve(VALIDATION, name), 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => line.split(','));

const close = (actual: number, expected: number, rel = 1e-9): void => {
  expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(rel * Math.abs(expected));
};

interface Row {
  regime: string;
  formedRadius: number | null;
  formedAngleDeg: number | null;
  springbackDeg: number | null;
  closedFormRatio: number | null;
  elasticLimitRadius: number;
  u: number;
}
interface Compensation {
  rows: {
    bendId?: string;
    toolRadius: number | null;
    toolAngleDeg: number | null;
    overbendDeg: number | null;
    regime: string;
    u?: number;
    sensitivity?: number | null;
    formedRadius: number | null;
    formedAngleDeg: number | null;
  }[];
  warnings: { code: string; ids: string[] }[];
  partId?: string;
  reviewRequired: boolean;
}
interface Check {
  status: string;
  findings: { code: string; severity: string; relayed?: boolean; ids: string[] }[];
  rows: Row[];
  reviewRequired: boolean;
}

const calcQuery = readJson('plans/prc_springback_calc.query.json');
const compQuery = readJson('plans/prc_springback_compensation.query.json');
const E = { value: 72000, unit: 'MPa', source: 'test input' };
const Y = { value: 300, unit: 'MPa', source: 'test input' };
const calcInputs = (extra: Record<string, unknown> = {}): { inputs: Record<string, unknown> } => ({
  inputs: { ...(calcQuery['inputs'] as Record<string, unknown>), ...extra },
});

const SOURCE = { citation: 'synthetic test fixture', locator: 'tests/unit/cae/process' };
const recordModel = (property: string, value: number, unit: string, basis: string): Record<string, unknown> => ({
  ...strengthModel(property, value, { basis, source: SOURCE, variables: [], validity: [] }),
  unit,
});
function materialDoc(basis: string): CadDocument {
  let doc = apply(createEmptyDocument(), 'create_material', {
    name: 'alloy',
    density: 0.0028,
    color: '#999999',
    metalness: 1,
    roughness: 0.4,
  });
  for (const [property, value, unit] of [
    ['E', 72000, 'MPa'],
    ['Fty', 300, 'MPa'],
    ['nu', 0.33, '1'],
  ] as const)
    doc = apply(doc, 'define_property_model', { material: 'alloy', model: recordModel(property, value, unit, basis) });
  return doc;
}

describe('springback numerics (TR-PRC-01)', () => {
  it('moment-curvature path equals the closed form to 1e-12 over u in (0, 0.49)', () => {
    for (let i = 1; i <= 49; i += 1) {
      const u = 0.01 * i;
      const Ri = u * 384;
      expect(Math.abs(Ri / formedRadius(Ri, 1.6, 72000, 300) - gardinerRatio(u))).toBeLessThan(1e-12);
    }
  });

  it('reproduces springback_ratio.csv at 1e-9 and flags the regime', () => {
    for (const [u, ratio, regime] of readCsv('springback_ratio.csv')) {
      close(gardinerRatio(Number(u)), Number(ratio));
      const Rf = formedRadius(Number(u) * 384, 1.6, 72000, 300);
      expect(Number.isFinite(Rf)).toBe(regime === 'plastic');
    }
  });

  it('plane strain uses E/(1-nu^2) and 2Y/sqrt3; uniaxial and a null nu pass through', () => {
    const planar = effectiveProperties(72000, 300, 0.33, 'plane_strain');
    close(planar.E, 72000 / (1 - 0.33 * 0.33), 1e-15);
    close(planar.Y, 600 / Math.sqrt(3), 1e-15);
    expect(effectiveProperties(72000, 300, 0.33, 'uniaxial')).toEqual({ E: 72000, Y: 300 });
    expect(effectiveProperties(72000, 300, null, 'plane_strain')).toEqual({ E: 72000, Y: 300 });
  });

  it('toolRadiusFor names why a target has no tool radius, and solves the others', () => {
    expect(toolRadiusFor(1e-12, 1.6, 72000, 300)).toBe('below_bracket');
    expect(toolRadiusFor(4.8, 1.6, 72000, 300)).toBeCloseTo(4.62653839002, 9);
  });

  it('sensitivity equals the finite-difference |d ln R_f / d ln Y| at fixed R_i', () => {
    const Ri = 40;
    const u = loadingParameter(Ri, 1.6, 72000, 300);
    const h = 1e-6;
    const numeric =
      Math.log(formedRadius(Ri, 1.6, 72000, 300 * (1 + h)) / formedRadius(Ri, 1.6, 72000, 300 * (1 - h))) / Math.log((1 + h) / (1 - h));
    expect(Math.abs(numeric)).toBeCloseTo(sensitivity(u), 5);
  });
});

describe('springback_calc (VC-PRC-10, 51, 53)', () => {
  it('VC-PRC-10.a/b: the fixture query gives R_f 4.98697250834 mm and 87.0921711264 deg', () => {
    const doc = createEmptyDocument();
    const before = structuredClone(doc);
    const result = execute(doc, 'springback_calc', calcQuery);
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([]);
    expect(result.document).toBe(doc);
    expect(doc).toEqual(before);
    const row = result.data as Row & { reviewRequired: boolean; reviewReason: string; unverified: boolean; method: string };
    close(row.formedRadius as number, 4.98697250834);
    close(row.formedAngleDeg as number, 87.0921711264);
    close(row.springbackDeg as number, 90 - 87.0921711264);
    close(row.closedFormRatio as number, 0.9625078125);
    close(row.u, 0.0125);
    expect(row.regime).toBe('plastic');
    expect(row.method).toBe('elastic_perfectly_plastic_pure_bending');
    expect(row.unverified).toBe(false);
    expect(result.summary).toContain('4.98697250834');
  });

  it('VC-PRC-10.c: plane strain with nu 0.33 gives R_f 4.99260081439 mm', () => {
    const row = data<Row>(
      createEmptyDocument(),
      'springback_calc',
      calcInputs({ stressState: 'plane_strain', nu: { value: 0.33, source: 'test input' } }),
    );
    close(row.formedRadius as number, 4.99260081439);
  });

  it('VC-PRC-10.d: R_i = E T/(2Y) = 192 mm is elastic with PRC_BEND_ELASTIC and null formed values', () => {
    const result = execute(createEmptyDocument(), 'springback_calc', calcInputs({ insideRadius_mm: 192 }));
    const row = result.data as Row & { warnings: { code: string }[] };
    expect(row.regime).toBe('elastic');
    expect(row.elasticLimitRadius).toBe(192);
    expect(row.formedRadius).toBeNull();
    expect(row.formedAngleDeg).toBeNull();
    expect(row.springbackDeg).toBeNull();
    expect(row.warnings.map((w) => w.code)).toEqual(['PRC_BEND_ELASTIC']);
    expect(result.summary).toContain('PRC_BEND_ELASTIC');
    const just = data<Row>(createEmptyDocument(), 'springback_calc', calcInputs({ insideRadius_mm: 191.9 }));
    expect(just.regime).toBe('plastic');
  });

  it('converts units: E in GPa, yield in psi, to MPa', () => {
    const row = data<Row & { inputs: { E: { value: number; unit: string }; Y: { value: number } } }>(
      createEmptyDocument(),
      'springback_calc',
      calcInputs({ E: { value: 72, unit: 'GPa', source: 's' }, yield: { value: 300 / 0.006894757293168361, unit: 'psi', source: 's' } }),
    );
    close(row.inputs.E.value, 72000);
    expect(row.inputs.E.unit).toBe('MPa');
    close(row.inputs.Y.value, 300);
    close(row.formedRadius as number, 4.98697250834, 1e-6);
  });

  it('VC-PRC-51: missing yield, blank source, non-positive and wrong-dimension values are refused with their codes', () => {
    const doc = createEmptyDocument();
    const without = { inputs: { ...(calcQuery['inputs'] as Record<string, unknown>) } };
    delete without.inputs['yield'];
    expectRefusal(doc, 'springback_calc', without, 'PRC_MATERIAL_INPUT_MISSING');
    expectRefusal(doc, 'springback_calc', calcInputs({ yield: { ...Y, source: '  ' } }), 'PRC_MATERIAL_INPUT_MISSING', 'inputs.yield');
    expectRefusal(doc, 'springback_calc', calcInputs({ yield: { ...Y, value: 0 } }), 'PRC_MATERIAL_INPUT_MISSING');
    expectRefusal(doc, 'springback_calc', calcInputs({ E: { ...E, unit: 'mm' } }), 'PRC_UNIT_INVALID');
    expectRefusal(doc, 'springback_calc', calcInputs({ E: { ...E, unit: 'furlong' } }), 'PRC_UNIT_INVALID');
    expectRefusal(
      doc,
      'springback_calc',
      calcInputs({ material: { recordId: 'alloy', yieldProperty: 'Fty' } }),
      'PRC_MATERIAL_INPUT_MISSING',
    );
  });

  it('plane strain without nu, or with nu outside (-1, 0.5) / unsourced, is PRC_POISSON_MISSING; uniaxial echoes a given nu', () => {
    const doc = createEmptyDocument();
    expectRefusal(doc, 'springback_calc', calcInputs({ stressState: 'plane_strain' }), 'PRC_POISSON_MISSING');
    expectRefusal(
      doc,
      'springback_calc',
      calcInputs({ stressState: 'plane_strain', nu: { value: 0.5, source: 's' } }),
      'PRC_POISSON_MISSING',
    );
    expectRefusal(
      doc,
      'springback_calc',
      calcInputs({ stressState: 'plane_strain', nu: { value: 0.3, source: ' ' } }),
      'PRC_POISSON_MISSING',
    );
    const echoed = data<{ inputs: { nu: { value: number } } }>(doc, 'springback_calc', calcInputs({ nu: { value: 0.33, source: 's' } }));
    expect(echoed.inputs.nu.value).toBe(0.33);
  });

  it('refuses T, R <= 0 and angles outside (0, 180] with PRC_GEOMETRY_INVALID', () => {
    const doc = createEmptyDocument();
    for (const [key, value] of [
      ['thickness_mm', 0],
      ['insideRadius_mm', -1],
      ['angle_deg', 0],
      ['angle_deg', 181],
    ] as const)
      expectRefusal(doc, 'springback_calc', calcInputs({ [key]: value }), 'PRC_GEOMETRY_INVALID', `inputs.${key}`);
    expect(execute(doc, 'springback_calc', calcInputs({ angle_deg: 180 })).rejected).toBeUndefined();
  });

  it('reads E, the named yield and nu from a material record; an unverified basis sets unverified', () => {
    const material = { recordId: 'alloy', yieldProperty: 'Fty' };
    const inputs = { ...(calcQuery['inputs'] as Record<string, unknown>) };
    delete inputs['E'];
    delete inputs['yield'];
    const doc = materialDoc('company');
    const row = data<Row & { unverified: boolean; inputs: { Y: { value: number; source: string } } }>(doc, 'springback_calc', {
      inputs: { ...inputs, material },
    });
    close(row.formedRadius as number, 4.98697250834);
    expect(row.inputs.Y.value).toBe(300);
    expect(row.inputs.Y.source).toContain('alloy Fty');
    const typical = data<{ unverified: boolean; unverifiedReasons: string[] }>(materialDoc('typical'), 'springback_calc', {
      inputs: { ...inputs, material },
    });
    expect(typical.unverified).toBe(true);
    expect(typical.unverifiedReasons.join(' ')).toContain('unverified');
    const planar = data<Row & { inputs: { nu: { value: number } } }>(doc, 'springback_calc', {
      inputs: { ...inputs, material, stressState: 'plane_strain' },
    });
    close(planar.formedRadius as number, 4.99260081439);
    expectRefusal(
      doc,
      'springback_calc',
      { inputs: { ...inputs, material: { recordId: 'nope', yieldProperty: 'Fty' } } },
      'PRC_MATERIAL_INPUT_MISSING',
    );
    expectRefusal(
      doc,
      'springback_calc',
      { inputs: { ...inputs, material: { recordId: 'alloy', yieldProperty: 'Fcy' } } },
      'PRC_MATERIAL_INPUT_MISSING',
    );
  });

  it('VC-PRC-53: every result says reviewRequired and not approved', () => {
    const result = execute(createEmptyDocument(), 'springback_calc', calcQuery);
    expect((result.data as { reviewRequired: boolean }).reviewRequired).toBe(true);
    expect(result.summary).toContain('Not approved');
  });
});

describe('springback_compensation (VC-PRC-20)', () => {
  it('VC-PRC-20.a/b: the fixture query gives tool R_i 4.62653839002 mm and 92.8768883175 deg', () => {
    const doc = createEmptyDocument();
    const before = structuredClone(doc);
    const result = execute(doc, 'springback_compensation', compQuery);
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([]);
    expect(doc).toEqual(before);
    const [row] = (result.data as Compensation).rows;
    close(row?.toolRadius as number, 4.62653839002);
    close(row?.toolAngleDeg as number, 92.8768883175);
    close(row?.overbendDeg as number, 2.87688831746);
    close(row?.formedRadius as number, 4.8);
    close(row?.formedAngleDeg as number, 90);
    expect((result.data as Compensation).reviewRequired).toBe(true);
  });

  it('reproduces every row of springback_compensation.csv at 1e-9', () => {
    const lines = readCsv('springback_compensation.csv');
    const targets = lines.map(([radius, angle]) => ({ formedRadius_mm: Number(radius), formedAngle_deg: Number(angle) }));
    const result = data<Compensation>(createEmptyDocument(), 'springback_compensation', { ...compQuery, targets });
    lines.forEach(([, , toolRadius, toolAngle, overbend], index) => {
      const row = result.rows[index];
      close(row?.toolRadius as number, Number(toolRadius));
      close(row?.toolAngleDeg as number, Number(toolAngle));
      close(row?.overbendDeg as number, Number(overbend));
    });
  });

  it('keys rows by the 07 bend id of a sheet part: the bracket (T 1.6, R 4.8, 90 deg) gives the fixture tool values', () => {
    const { doc, part } = bracket();
    const material = { ...(compQuery['material'] as Record<string, unknown>) };
    const result = data<Compensation>(doc, 'springback_compensation', { id: part, material, stressState: 'uniaxial' });
    expect(result.partId).toBe(part);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.bendId).toBeTruthy();
    close(result.rows[0]?.toolRadius as number, 4.62653839002);
    close(result.rows[0]?.toolAngleDeg as number, 92.8768883175);
    const without = { ...material };
    delete without['thickness_mm'];
    close(
      data<Compensation>(doc, 'springback_compensation', { id: part, material: without, stressState: 'uniaxial' }).rows[0]
        ?.toolRadius as number,
      4.62653839002,
    );
    const combined = data<Compensation>(doc, 'springback_compensation', {
      id: part,
      targets: [{ formedRadius_mm: 3.2, formedAngle_deg: 90 }],
      material,
      stressState: 'uniaxial',
    });
    expect(combined.rows).toHaveLength(2);
    close(combined.rows[1]?.toolRadius as number, 3.1219579303);
  });

  it('reports a target below the search floor as PRC_TARGET_UNREACHABLE (below_bracket) with null tool values', () => {
    const result = data<Compensation>(createEmptyDocument(), 'springback_compensation', {
      ...compQuery,
      targets: [{ formedRadius_mm: 1e-9, formedAngle_deg: 90 }],
    });
    expect(result.rows[0]).toMatchObject({
      regime: 'unreachable',
      reason: 'below_bracket',
      toolRadius: null,
      toolAngleDeg: null,
      overbendDeg: null,
    });
    expect(result.warnings.map((w) => w.code)).toEqual(['PRC_TARGET_UNREACHABLE']);
  });

  it('returns the sensitivity kappa of every plastic row, without a warning (192 mm target: kappa 1.243)', () => {
    const result = data<Compensation>(createEmptyDocument(), 'springback_compensation', {
      ...compQuery,
      targets: [
        { formedRadius_mm: 192, formedAngle_deg: 90 },
        { formedRadius_mm: 4.8, formedAngle_deg: 90 },
      ],
    });
    const [far, near] = result.rows;
    expect(far?.toolRadius).toBeCloseTo(79.5, 0);
    close(far?.formedRadius as number, 192);
    const u = far?.u as number;
    close(far?.sensitivity as number, (3 * u * (2 * u + 1)) / ((u + 1) * (1 - 2 * u)));
    expect(far?.sensitivity as number).toBeCloseTo(1.243, 3);
    expect(near?.sensitivity as number).toBeLessThan(far?.sensitivity as number);
    expect(result.warnings).toEqual([]);
  });

  it('a target of 1e13 mm does not converge: PRC_TARGET_UNREACHABLE with reason not_converged', () => {
    const result = data<Compensation & { rows: { reason?: string; sensitivity: number | null }[] }>(
      createEmptyDocument(),
      'springback_compensation',
      { ...compQuery, targets: [{ formedRadius_mm: 1e13, formedAngle_deg: 90 }] },
    );
    expect(result.rows[0]).toMatchObject({ regime: 'unreachable', reason: 'not_converged', toolRadius: null, sensitivity: null });
    expect(result.warnings.map((w) => w.code)).toEqual(['PRC_TARGET_UNREACHABLE']);
  });

  it('a part whose only bend is a closed hem, with id and no targets, is PRC_NO_BENDS', () => {
    const { doc, part } = plate(40, 30);
    const hemmed = apply(doc, 'add_hem', { id: part, edge: { near: [40, 15, 0] }, hemType: 'closed', length: 10 });
    expectRefusal(
      hemmed,
      'springback_compensation',
      { id: part, material: compQuery['material'], stressState: 'uniaxial' },
      'PRC_NO_BENDS',
    );
  });

  it('works plane strain and from a material record', () => {
    const doc = materialDoc('company');
    const material = { thickness_mm: 1.6, recordId: 'alloy', yieldProperty: 'Fty' };
    const row = data<Compensation>(doc, 'springback_compensation', { ...compQuery, material, stressState: 'plane_strain' }).rows[0];
    expect(Math.abs((row?.toolRadius as number) - 4.62653839002)).toBeGreaterThan(1e-4);
    close(row?.formedRadius as number, 4.8);
    const uniaxial = data<Compensation>(doc, 'springback_compensation', { ...compQuery, material }).rows[0];
    close(uniaxial?.toolRadius as number, 4.62653839002);
  });

  it('refuses with the stable codes and leaves the document untouched', () => {
    const doc = createEmptyDocument();
    const material = compQuery['material'] as Record<string, unknown>;
    expectRefusal(doc, 'springback_compensation', { material, stressState: 'uniaxial' }, 'PRC_NO_BENDS');
    expectRefusal(doc, 'springback_compensation', { id: 'ghost', material, stressState: 'uniaxial' }, 'PRC_NO_BENDS');
    const { thickness_mm: _drop, ...noThickness } = material as { thickness_mm: number };
    expectRefusal(doc, 'springback_compensation', { ...compQuery, material: noThickness }, 'PRC_GEOMETRY_INVALID');
    expectRefusal(
      doc,
      'springback_compensation',
      { ...compQuery, targets: [{ formedRadius_mm: 0, formedAngle_deg: 90 }] },
      'PRC_GEOMETRY_INVALID',
    );
    expectRefusal(
      doc,
      'springback_compensation',
      { ...compQuery, material: { ...material, yield: undefined } },
      'PRC_MATERIAL_INPUT_MISSING',
    );
    expectRefusal(
      doc,
      'springback_compensation',
      { ...compQuery, material: { ...material, recordId: 'alloy' } },
      'PRC_MATERIAL_INPUT_MISSING',
      'material.yieldProperty',
    );
    expectRefusal(doc, 'springback_compensation', { ...compQuery, stressState: 'plane_strain' }, 'PRC_POISSON_MISSING');
    const { doc: sheetDoc, part } = bracket();
    expectRefusal(
      sheetDoc,
      'springback_compensation',
      { id: part, material: { ...material, thickness_mm: 2 }, stressState: 'uniaxial' },
      'PRC_GEOMETRY_INVALID',
    );
    const flat = bracket({}, false);
    expectRefusal(flat.doc, 'springback_compensation', { id: flat.part, material, stressState: 'uniaxial' }, 'PRC_NO_BENDS');
  });
});

describe('check_process (VC-PRC-50, 51, 53)', () => {
  const material = compQuery['material'] as Record<string, unknown>;
  const ROW = {
    material: '2024-T3',
    temper: 'T3',
    thickness: 1.6,
    minInsideRadius: 6,
    units: 'mm',
    bendAngle: 90,
    source: 'synthetic test row (not engineering data)',
    verification: 'unverified',
  };

  it('VC-PRC-50: relays FTR_BEND_RADIUS_BELOW_MIN from check_sheet_metal for a bend under the radius-table minimum', () => {
    const built = bracket();
    const doc = apply(built.doc, 'import_bend_radius_table', { rows: [ROW] });
    const before = structuredClone(doc);
    const check = data<Check>(doc, 'check_process', { id: built.part, material, stressState: 'uniaxial' });
    expect(doc).toEqual(before);
    const relayed = check.findings.find((f) => f.code === 'FTR_BEND_RADIUS_BELOW_MIN');
    expect(relayed).toMatchObject({ severity: 'fail', relayed: true });
    expect(check.status).toBe('fail');
    expect(check.reviewRequired).toBe(true);
    close(check.rows[0]?.formedRadius as number, 4.98697250834);
  });

  it('without a threshold: PRC_THRESHOLD_UNSET and no PRC_SPRINGBACK_LARGE; with one the large springback is flagged with its source', () => {
    const built = bracket();
    const base = { id: built.part, material, stressState: 'uniaxial' };
    const unset = data<Check>(built.doc, 'check_process', base);
    const codes = unset.findings.map((f) => f.code);
    expect(codes).toContain('PRC_THRESHOLD_UNSET');
    expect(codes).not.toContain('PRC_SPRINGBACK_LARGE');
    expect(codes).toContain('FTR_BEND_RADIUS_NO_TABLE_ROW');
    expect(unset.status).toBe('warn');
    const large = data<Check>(built.doc, 'check_process', { ...base, springbackThreshold: { deg: 2, source: 'company rule' } });
    expect(large.findings.find((f) => f.code === 'PRC_SPRINGBACK_LARGE')).toMatchObject({
      value: expect.closeTo(2.9078288736, 6),
      limit: 2,
      source: 'company rule',
    });
    expect(large.findings.map((f) => f.code)).not.toContain('PRC_THRESHOLD_UNSET');
    const fine = data<Check>(built.doc, 'check_process', { ...base, springbackThreshold: { deg: 5, source: 'company rule' } });
    expect(fine.findings.map((f) => f.code)).not.toContain('PRC_SPRINGBACK_LARGE');
  });

  it('a yield so high that R_i >= E T/(2Y) gives PRC_BEND_ELASTIC; an unverified record gives PRC_MATERIAL_UNVERIFIED', () => {
    const built = bracket();
    const soft = { ...material, yield: { value: 20000, unit: 'MPa', source: 'test input' } };
    const check = data<Check>(built.doc, 'check_process', { id: built.part, material: soft, stressState: 'uniaxial' });
    expect(check.findings.find((f) => f.code === 'PRC_BEND_ELASTIC')).toMatchObject({
      severity: 'warn',
      ids: [built.part, expect.any(String)],
    });
    expect(check.rows[0]?.regime).toBe('elastic');
    const rec = bracket();
    let doc = rec.doc;
    doc = apply(doc, 'create_material', { name: 'alloy', density: 0.0028, color: '#999999', metalness: 1, roughness: 0.4 });
    for (const [property, value] of [
      ['E', 72000],
      ['Fty', 300],
    ] as const)
      doc = apply(doc, 'define_property_model', { material: 'alloy', model: recordModel(property, value, 'MPa', 'typical') });
    const flagged = data<Check>(doc, 'check_process', {
      id: rec.part,
      material: { recordId: 'alloy', yieldProperty: 'Fty' },
      stressState: 'uniaxial',
    });
    expect(flagged.findings.map((f) => f.code)).toContain('PRC_MATERIAL_UNVERIFIED');
  });

  it('refuses with codes: unknown part, bad thickness, bad threshold, missing material, plane strain without nu', () => {
    const built = bracket();
    const base = { id: built.part, material, stressState: 'uniaxial' };
    expectRefusal(built.doc, 'check_process', { ...base, id: 'ghost' }, 'PRC_NO_BENDS');
    expectRefusal(built.doc, 'check_process', { ...base, material: { ...material, thickness_mm: -1 } }, 'PRC_GEOMETRY_INVALID');
    expectRefusal(built.doc, 'check_process', { ...base, springbackThreshold: { deg: 2, source: ' ' } }, 'PRC_GEOMETRY_INVALID');
    expectRefusal(built.doc, 'check_process', { ...base, springbackThreshold: { deg: 0, source: 's' } }, 'PRC_GEOMETRY_INVALID');
    expectRefusal(built.doc, 'check_process', { ...base, material: { thickness_mm: 1.6 } }, 'PRC_MATERIAL_INPUT_MISSING');
    expectRefusal(built.doc, 'check_process', { ...base, material: { ...material, recordId: 'x' } }, 'PRC_MATERIAL_INPUT_MISSING');
    expectRefusal(built.doc, 'check_process', { ...base, stressState: 'plane_strain' }, 'PRC_POISSON_MISSING');
  });
});

describe('hems and sharp bends are outside the pure-bending model', () => {
  const material = compQuery['material'] as Record<string, unknown>;
  const withHem = (hemType: 'closed' | 'open'): { doc: CadDocument; part: string } => {
    const built = bracket();
    const doc = apply(built.doc, 'add_hem', {
      id: built.part,
      edge: { near: [0, 25, 0] },
      hemType,
      length: 10,
      ...(hemType === 'open' ? { gap: 3.2 } : {}),
    });
    return { doc, part: built.part };
  };

  it.each(['closed', 'open'] as const)(
    'springback_compensation keeps the real bend and reports the %s hem as PRC_BEND_OUTSIDE_MODEL',
    (hemType) => {
      const { doc, part } = withHem(hemType);
      const result = data<Compensation & { warnings: { code: string; ids: string[] }[] }>(doc, 'springback_compensation', {
        id: part,
        material,
        stressState: 'uniaxial',
      });
      expect(result.rows).toHaveLength(1);
      close(result.rows[0]?.toolRadius as number, 4.62653839002);
      const outside = result.warnings.filter((w) => w.code === 'PRC_BEND_OUTSIDE_MODEL');
      expect(outside).toHaveLength(1);
      expect(outside[0]?.ids).not.toContain(result.rows[0]?.bendId);
    },
  );

  it('check_process computes no numeric row for the hem and reports it', () => {
    const { doc, part } = withHem('closed');
    const check = data<Check>(doc, 'check_process', { id: part, material, stressState: 'uniaxial' });
    expect(check.rows).toHaveLength(1);
    const outside = check.findings.filter((f) => f.code === 'PRC_BEND_OUTSIDE_MODEL');
    expect(outside).toHaveLength(1);
    expect(check.rows.map((row) => (row as { bendId?: string }).bendId)).not.toContain(outside[0]?.ids[1]);
  });

  it('check_process refuses a thickness that disagrees with the 07 rule', () => {
    const { doc, part } = bracket();
    expectRefusal(
      doc,
      'check_process',
      { id: part, material: { ...material, thickness_mm: 2 }, stressState: 'uniaxial' },
      'PRC_GEOMETRY_INVALID',
    );
  });
});
