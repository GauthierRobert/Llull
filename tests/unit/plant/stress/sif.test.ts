/**
 * Plant 07 PST M1: pipe_sif. VC-PST-01 (bend h, k, ii, io against sif_flexibility.json, 1e-4 rel, grade A) and VC-PST-02 (tee and olet arithmetic
 * against closed_forms_output.json = PSI test_sifs.py, grade B reported). Hand check NPS 6 Sch 40 LR: r2 = (6.625 - 0.280) / 2 = 3.1725 in,
 * h = 0.280 x 9 / 3.1725^2 = 0.250379, ii = 0.9 / h^(2/3) = 2.26557.
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { pow } from '@lib/pow';
import { createEmptyDocument } from '@core/model/types';
import { data, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { expectRel, MM_PER_IN, referenceData } from './stressFixtures';

interface SifCase {
  id: string;
  inputs: { DoIn?: number; Tin?: number; R1In?: number; DoMm?: number; Tmm?: number; R1Mm?: number };
  expected: { h: number; k: number; ii: number; io: number };
}
interface Sif {
  h: number | null;
  k: number;
  ii: number;
  io: number;
  grade: string;
  rule: string;
  reviewRequired: boolean;
  warnings: Array<{ code: string }>;
  ruleRows: Array<{ id: string; grade: string }>;
}

const doc = createEmptyDocument();
const sif = (params: Record<string, unknown>): Sif => data<Sif>(doc, 'pipe_sif', params);

describe('VC-PST-01 bend factors (grade A)', () => {
  const { cases } = referenceData<{ cases: SifCase[] }>('sif_flexibility.json');

  it.each(cases.map((entry) => [entry.id, entry] as const))('%s matches the reference to 1e-4', (_id, entry) => {
    const { inputs, expected } = entry;
    const toMm = inputs.DoIn === undefined ? 1 : MM_PER_IN;
    const result = sif({
      component: 'elbow',
      odMm: (inputs.DoIn ?? inputs.DoMm ?? 0) * toMm,
      wallMm: (inputs.Tin ?? inputs.Tmm ?? 0) * toMm,
      bendRadiusMm: (inputs.R1In ?? inputs.R1Mm ?? 0) * toMm,
      rule: 'B31.3-2018',
    });
    for (const key of ['h', 'k', 'ii', 'io'] as const) expectRel(result[key] as number, expected[key], 1e-4, `${entry.id} ${key}`);
    expect(result.grade).toBe('A');
    expect(result.reviewRequired).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('a bend and an elbow share the formula', () => {
    const base = { odMm: 168.3, wallMm: 7.11, bendRadiusMm: 228.6, rule: 'B31.3-2018' };
    const pick = (result: Sif): number[] => [result.h as number, result.k, result.ii, result.io];
    expect(pick(sif({ component: 'bend', ...base }))).toEqual(pick(sif({ component: 'elbow', ...base })));
  });

  it('floors every factor at 1 for a stiff thick bend', () => {
    const result = sif({ component: 'bend', odMm: 100, wallMm: 20, bendRadiusMm: 1000, rule: 'B31.3-2016' });
    expect([result.k, result.ii, result.io]).toEqual([1, 1, 1]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['PST_SIF_CLAMPED']);
  });

  it('a fitted-range bend (h <= 1, no floor) raises no clamp warning', () => {
    expect(sif({ component: 'elbow', odMm: 168.3, wallMm: 7.11, bendRadiusMm: 228.6, rule: 'B31.3-2018' }).warnings).toEqual([]);
  });

  it('B31.1 returns one SIF for both planes (the in-plane value)', () => {
    const result = sif({ component: 'elbow', odMm: 168.3, wallMm: 7.11, bendRadiusMm: 228.6, rule: 'B31.1-2018' });
    expectRel(result.ii, 2.2665, 1e-4);
    expect(result.io).toBe(result.ii);
  });
});

describe('VC-PST-02 tees and olets (PSI NPS 3, T 0.216 in, grade B)', () => {
  const { tee_nps3: tee } = referenceData<{ tee_nps3: Record<string, number> }>('closed_forms_output.json');
  const nps3 = { odMm: 3.5 * MM_PER_IN, wallMm: 0.216 * MM_PER_IN, rule: 'B31.3-2018' };

  it.each([
    ['unreinforced_tee', {}, 'unreinforced'],
    ['welding_tee', {}, 'welding_31'],
    ['weldolet', {}, 'weldolet_33'],
    ['reinforced_tee', { padMm: 0.25 * MM_PER_IN }, 'reinforced_pad_0p25'],
  ] as const)('%s out-of-plane SIF equals the closed form', (component, extra, key) => {
    const result = sif({ component, ...nps3, ...extra });
    expectRel(result.io, tee[key] as number, 1e-4, component);
    expect(result.k).toBe(1);
    // Table D300: ii = 0.75 io + 0.25 for tees, ii = io for a branch welded-on fitting (audit C-23)
    expectRel(result.ii, component === 'weldolet' ? result.io : Math.max(1, 0.75 * result.io + 0.25), 1e-12);
    expect(result.grade).toBe('B');
    expect(result.ruleRows.map((row) => row.grade)).toEqual(['B']);
  });

  it('a pad thicker than 1.5 T counts no further: h = 4 T / r2 (audit C-07: ii 1.99, not 1.63)', () => {
    // DN300: r2 = (323.9 - 9.53) / 2 = 157.185 mm; h = 4 x 9.53 / 157.185 = 0.242517; io = 0.9 / 0.388907 = 2.31418; ii = 0.75 io + 0.25 = 1.98563
    const dn300 = { component: 'reinforced_tee', odMm: 323.9, wallMm: 9.53, rule: 'B31.3-2018' };
    const thick = sif({ ...dn300, padMm: 2 * 9.53 });
    expectRel(thick.h as number, 0.242517, 1e-5);
    expectRel(thick.io, 2.31418, 1e-4);
    expectRel(thick.ii, 1.98563, 1e-4);
    // a still thicker pad changes nothing; at exactly 1.5 T the pad formula applies: h = 1.75^2.5 T / r2 = 4.0513 T / r2
    expect(sif({ ...dn300, padMm: 50 }).ii).toBe(thick.ii);
    expectRel(sif({ ...dn300, padMm: 1.5 * 9.53 }).h as number, (1.75 ** 2.5 * 9.53) / 157.185, 1e-9);
  });

  it('a weldolet has the same factor in both planes: NPS 3 ii = io = 1.5698 (audit C-23)', () => {
    const result = sif({ component: 'weldolet', ...nps3 });
    expectRel(result.ii, 1.56981, 1e-4);
  });

  it('B31.1 tees carry one SIF (ii = io)', () => {
    const result = sif({ component: 'welding_tee', ...nps3, rule: 'B31.1-2018' });
    expect(result.ii).toBe(result.io);
  });

  it('butt weld is 1.0 with no h', () => {
    const result = sif({ component: 'butt_weld', ...nps3 });
    expect([result.h, result.k, result.ii, result.io]).toEqual([null, 1, 1, 1]);
  });
});

describe('editions that need B31J (VC-PST-19 stays TBD)', () => {
  const elbow = { component: 'elbow', odMm: 168.3, wallMm: 7.11, bendRadiusMm: 228.6 };

  it.each(['B31.3-2020', 'B31.3-2022', 'B31.1-2020'])(
    '%s returns the appendix D value with a non-hideable PST_SIF_EDITION warning',
    (rule) => {
      const result = sif({ ...elbow, rule });
      expect(result.warnings.map((warning) => warning.code)).toEqual(['PST_SIF_EDITION']);
      expect(result.ruleRows.map((row) => row.id)).toContain('SIF-B31J');
      expectRel(result.ii, 2.2665, 1e-4);
    },
  );

  it('rule user returns the supplied factors unchanged and unverified', () => {
    const result = data<Sif & { unverified: boolean; source: string }>(doc, 'pipe_sif', {
      ...elbow,
      rule: 'user',
      userSif: { ii: 3.1, io: 2.7, k: 5.5, source: 'B31J-2017 table (licensed copy)' },
    });
    expect([result.ii, result.io, result.k]).toEqual([3.1, 2.7, 5.5]);
    expect(result.unverified).toBe(true);
    expect(result.source).toContain('B31J');
    expect(result.warnings.map((warning) => warning.code)).toEqual(['PST_SIF_UNVERIFIED']);
  });

  it('a reducer accepts user factors (no read source for its formula)', () => {
    const result = sif({
      component: 'reducer',
      odMm: 168.3,
      wallMm: 7.11,
      rule: 'user',
      userSif: { ii: 1.5, io: 1.5, k: 1, source: 'vendor' },
    });
    expect(result.ii).toBe(1.5);
  });
});

describe('refusals (unchanged document, stable code, path)', () => {
  const elbow = { component: 'elbow', odMm: 168.3, wallMm: 7.11, bendRadiusMm: 228.6, rule: 'B31.3-2018' };

  it.each([
    ['elbow without a radius', { ...elbow, bendRadiusMm: undefined }, 'bendRadiusMm'],
    ['reinforced tee without a pad', { ...elbow, component: 'reinforced_tee' }, 'padMm'],
    ['sweepolet', { ...elbow, component: 'sweepolet' }, 'component'],
    ['reducer', { ...elbow, component: 'reducer' }, 'component'],
    ['bend radius below the pipe mean radius', { ...elbow, bendRadiusMm: 50 }, 'bendRadiusMm'],
    ['wall at half the diameter', { ...elbow, wallMm: 84.15 }, 'wallMm'],
    ['rule user without factors', { ...elbow, rule: 'user' }, 'userSif'],
  ])('%s -> PST_PARAM_INVALID', (_label, params, path) => {
    expectRefusal(doc, 'pipe_sif', params, 'PST_PARAM_INVALID', path);
  });

  it('rejects an unknown rule and a missing edition at the schema', () => {
    for (const rule of ['B31.3', 'B31.3-1999', undefined]) {
      const result = execute(doc, 'pipe_sif', { ...elbow, rule });
      expect(result.rejected).toBe(true);
      expect(result.document).toBe(doc);
    }
  });

  it('is pure', () => {
    expectPure(doc, () => execute(doc, 'pipe_sif', elbow));
  });
});

describe('pipe_sif flangedEnds (PST-FU2, code correction factor C1 on k and i)', () => {
  const base = { component: 'bend', odMm: 168.275, wallMm: 7.112, bendRadiusMm: 228.6, rule: 'B31.3-2018' } as const;
  const h0 = 0.250379;
  const empty = createEmptyDocument();

  it('k and i are multiplied by C1 = h^(1/6) (one end) or h^(1/3) (both); h is unchanged (hand numbers)', () => {
    const plain = data<Sif>(empty, 'pipe_sif', base);
    expectRel(plain.h as number, h0, 1e-5);
    expect(plain.grade).toBe('A');
    const one = data<Sif>(empty, 'pipe_sif', { ...base, flangedEnds: 1 });
    expectRel(one.h as number, h0, 1e-5, 'h unchanged');
    expectRel(one.k, 5.2318, 2e-4, 'k one');
    expectRel(one.ii, 1.7986, 2e-4, 'ii one');
    expectRel(one.io, 1.4989, 2e-4, 'io one');
    expect(one.grade).toBe('B');
    expect(one.ruleRows.map((row) => row.id)).toContain('SIF-BEND-FLANGED');
    const both = data<Sif>(empty, 'pipe_sif', { ...base, flangedEnds: 2 });
    expectRel(both.k, 4.1535, 2e-4, 'k both');
    expectRel(both.ii, 1.4279, 2e-4, 'ii both');
    expectRel(both.io, 1.19, 2e-4, 'io both');
    expect(both.k).toBeLessThan(one.k);
    expect(one.k).toBeLessThan(plain.k);
    expectRel(both.k, (pow(h0, 1 / 3) * 1.65) / h0, 1e-6, 'k = C1 x 1.65 / h');
    expect(data<Sif>(empty, 'pipe_sif', { ...base, flangedEnds: 0 }).k).toBe(plain.k);
  });

  it('refuses flangedEnds on a component that is not a bend and with rule user', () => {
    expectRefusal(
      empty,
      'pipe_sif',
      { component: 'welding_tee', odMm: 168.275, wallMm: 7.112, rule: 'B31.3-2018', flangedEnds: 1 },
      'PST_PARAM_INVALID',
      'flangedEnds',
    );
    expectRefusal(
      empty,
      'pipe_sif',
      { ...base, rule: 'user', flangedEnds: 1, userSif: { ii: 2, io: 2, k: 3, source: 'test' } },
      'PST_PARAM_INVALID',
      'flangedEnds',
    );
  });
});
