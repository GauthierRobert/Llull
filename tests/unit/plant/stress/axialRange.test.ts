/**
 * Axial force stress in the displacement stress range (audit C-02; B31.3 319.4.4 eq. (17): S_E = sqrt((|S_a| + S_b)^2 + (2 S_t)^2), S_a = i_a F_a / A_p).
 * Reference by hand: a pipe held axially at both ends keeps the strain alpha dT as stress, S_a = E alpha dT = 203000 x 12e-6 x 160 = 389.76 MPa, whatever its size and length.
 */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { anchorAt, analyzed, baseDoc, cases, conditioned, withModel, withPipe, type AnalysisData } from './m3Fixtures';
import { expectRel } from './stressFixtures';

const DN200 = { odMm: 219.1, wallMm: 8.18 };
const E = 203000;
const ALPHA = 12e-6;
const RANGE = [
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

function anchored(points: number[][], length: number, rule: string, list: unknown[] = RANGE): { doc: CadDocument; id: string } {
  const pipe = withPipe(baseDoc(), points, DN200.odMm);
  const model = withModel(pipe.doc, [pipe.id], { rule });
  let doc = conditioned(
    model.doc,
    model.id,
    { installTempC: 20, temperatures: [{ name: 'T1', tempC: 180 }], wallMm: DN200.wallMm },
    { youngsModulusMPa: E, thermal: { meanCtePerK: ALPHA } },
  );
  doc = anchorAt(anchorAt(doc, model.id, pipe.id, 0), model.id, pipe.id, length);
  return { doc: cases(doc, model.id, list), id: model.id };
}
const straight = [
  [0, 0, 3000],
  [10000, 0, 3000],
];
const rowsOf = (data: AnalysisData, name: string): NonNullable<NonNullable<AnalysisData['details']>['stresses']> =>
  (data.details?.stresses ?? []).filter((row) => row.case === name);

describe('a straight pipe between two anchors, dT 160 K (audit C-02)', () => {
  it.each(['B31.3-2018', 'B31.3-2022', 'B31.1-2018', 'B31.1-2022'])('%s: S_E = E alpha dT = 389.76 MPa and the check fails', (rule) => {
    const { doc, id } = anchored(straight, 10000, rule);
    const data = analyzed(doc, id, { include: ['stresses', 'reactions'] });
    const rows = rowsOf(data, 'EXP');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expectRel(row.stressMPa, E * ALPHA * 160, 1e-6, `${rule} ${row.element}`);
    expect(data.status).toBe('fail');
    expect(data.findings.map((finding) => finding.code)).toContain('PST_EXPANSION_OVERSTRESS');
  });

  it('a scalar combination of the operating state carries it too', () => {
    const { doc, id } = anchored(straight, 10000, 'B31.3-2018', [
      { name: 'HOT', type: 'OPE', basic: ['T1'] },
      { name: 'EXP', type: 'EXP', method: 'scalar', combine: [{ case: 'HOT', factor: 1 }] },
    ]);
    for (const row of rowsOf(analyzed(doc, id, { include: ['stresses', 'reactions'] }), 'EXP'))
      expectRel(row.stressMPa, E * ALPHA * 160, 1e-6);
  });
});

describe('sustained axial force (sibling of C-02)', () => {
  // a riser hanging from its top anchor: N = w L at the top, S_a = w L / A = rho g L whatever the section; 20 m of steel at the density of the model
  it.each(['B31.3-2018', 'B31.1-2018'])('%s: the weight of a hanging riser is axial stress at its anchor', (rule) => {
    const pipe = withPipe(
      baseDoc(),
      [
        [0, 0, 0],
        [0, 0, 20000],
      ],
      DN200.odMm,
    );
    const model = withModel(pipe.doc, [pipe.id], { rule });
    let doc = conditioned(model.doc, model.id, { wallMm: DN200.wallMm });
    doc = anchorAt(doc, model.id, pipe.id, 20000);
    doc = cases(doc, model.id, [{ name: 'SUS', type: 'SUS', basic: ['W'] }]);
    const data = analyzed(doc, model.id, { include: ['stresses', 'reactions'] });
    const reaction = data.details?.reactions?.find((row) => Math.abs(row.forceN[2] as number) > 1);
    const area = (Math.PI / 4) * (DN200.odMm ** 2 - (DN200.odMm - 2 * DN200.wallMm) ** 2);
    const expected = Math.abs(reaction?.forceN[2] as number) / area;
    expect(expected).toBeGreaterThan(1.4);
    expectRel(Math.max(...rowsOf(data, 'SUS').map((row) => row.stressMPa)), expected, 1e-6);
  });
});
