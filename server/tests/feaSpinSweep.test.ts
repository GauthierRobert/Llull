/**
 * Spin sweep of a modal analysis (14 FLL-D25) on REAL CalculiX 2.21: a rotating uniform cantilever blade, beam idealization (B32, llull's own line mesh), steel E 210 GPa,
 * nu 0.3, 7800 kg/m^3, blade 500 x 40 x 20 mm (thickness 20 mm along the rotation axis z = flap, width 40 mm in the rotation plane = lag), spun about z through the origin,
 * root at x = hub radius. Each speed is a `*STATIC` + `*STEP, PERTURBATION` `*FREQUENCY` pair; the references are
 * - the Ritz solution of the Euler-Bernoulli rotating beam (`rotatingBeamRitz.ts`), which reproduces the literature Southwell coefficient K = 1.1933 (first flap mode, no hub;
 *   Wright, Smith, Thresher, Wang 1982) and the unspun eigenvalue 12.3624 (beta L = 1.8751);
 * - the Southwell relation f^2 = f0^2 + K Omega^2 with K = 1.1933 at the speeds where gamma is small, and K - 1 for the lag mode (the centrifugal softening term).
 * Tolerances (measured: flap +0.67 % unspun, shrinking to +0.31 % at 4500 rpm, lag within 0.05 %; the unspun flap offset is the shear / rotary inertia the Euler-Bernoulli reference omits):
 * 1 % on frequencies against the Ritz solution, 0.5 % against Southwell K = 1.1933 (hub 0). The unspun point must equal the plain modal case solved separately. Skipped without CalculiX.
 */

import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { isRecord } from '@lib/isRecord';
import { HAS_CCX } from './feaTestSupport';
import { dataOf, Workspace } from './feaThermomechSupport';
import { rotatingBeamHz, rotatingBeamLambda } from './rotatingBeamRitz';

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const LENGTH = 500;
const WIDTH = 40;
const THICKNESS = 20;
const E = 210000;
const RHO = 7.8e-9;
const SPEEDS = [1500, 3000, 4500];
const AREA = WIDTH * THICKNESS;
const FLAP_INERTIA = (WIDTH * THICKNESS ** 3) / 12;
const LAG_INERTIA = (THICKNESS * WIDTH ** 3) / 12;

type Step = Record<string, unknown>;

function plan(hub: number, sweep: boolean): Step[] {
  return [
    { command: 'set_units', params: { units: 'mm' } },
    {
      command: 'add_box',
      params: { size: [LENGTH, WIDTH, THICKNESS], position: [hub, -WIDTH / 2, -THICKNESS / 2], anchor: 'min' },
      as: 'bar',
    },
    { command: 'create_material', params: { name: 'st', density: 0.0078 } },
    {
      command: 'add_material_model',
      params: {
        material: 'st',
        id: 'elastic',
        model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
        basis: 'company',
        source: { citation: 'test input' },
      },
    },
    { command: 'define_constitutive_set', params: { material: 'st', set: { id: 'set', elastic: 'elastic' }, makeDefault: true } },
    { command: 'assign_material', params: { materialName: 'st', entityIds: ['$bar'] } },
    { command: 'create_analysis', params: { name: 'blade', analysisType: 'modal', modes: 4 }, as: 'an' },
    { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$bar', idealization: 'beam' } },
    {
      command: 'add_fea_constraint',
      params: { analysisId: '$an', name: 'root', kind: 'fixed', target: { entityId: '$bar', facesNear: [[hub, 0, 0]] } },
    },
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: LENGTH / 16, order: 2 } },
    ...(sweep ? [{ command: 'set_modal_spin_sweep', params: { analysisId: '$an', axis: [0, 0, 1], point: [0, 0, 0], rpm: SPEEDS } }] : []),
  ];
}

interface Eigen {
  modes: number[];
  spin: { rpm: number; frequenciesHz: number[] }[];
}

async function solveCase(name: string, hub: number, sweep: boolean): Promise<Eigen> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(plan(hub, sweep)));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  await session.mesh(analysisId);
  await session.solve(analysisId);
  const { json } = await session.cli('analysis_report', `analysisId=${analysisId}`);
  const eigen = dataOf(json)['eigen'];
  if (!isRecord(eigen) || !Array.isArray(eigen['modes'])) throw new Error(String(json['summary']));
  const modes = (eigen['modes'] as Record<string, unknown>[]).map((mode) => Number(mode['frequencyHz']));
  // the .frd holds the unspun modes only (a spun step must not write its static or mode sets): mode 5 of 4 is refused, mode 4 is read
  const last = await session.cli('fea_result_field', `analysisId=${analysisId}`, 'field=u_mag', 'mode=4');
  const beyond = await session.cli('fea_result_field', `analysisId=${analysisId}`, 'field=u_mag', 'mode=5');
  expect(last.code, String(last.json['summary'])).toBe(0);
  expect(beyond.code).not.toBe(0);
  const spin = Array.isArray(eigen['spin']) ? (eigen['spin'] as Eigen['spin']) : [];
  return { modes, spin };
}

const note = (label: string, fe: number, exact: number): number => {
  if (process.env['LLULL_SPIN_REPORT'] !== undefined)
    appendFileSync(process.env['LLULL_SPIN_REPORT'], `${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(3)} %\n`);
  return Math.abs(fe / exact - 1);
};

const ritz = (hub: number, rpm: number, plane: 'flap' | 'lag'): number =>
  rotatingBeamHz({ E, rho: RHO, area: AREA, inertia: plane === 'flap' ? FLAP_INERTIA : LAG_INERTIA, length: LENGTH, hub, rpm, plane });

describe('Ritz reference of the rotating cantilever', () => {
  it('reproduces the unspun eigenvalue (beta L)^4 and the literature Southwell coefficient K = 1.1933', () => {
    const lambda0 = rotatingBeamLambda(0, 0, 'flap');
    expect(Math.abs(lambda0 / 1.875104 ** 4 - 1)).toBeLessThan(1e-6);
    const gamma = 1e-3;
    const K = (rotatingBeamLambda(0, gamma, 'flap') - lambda0) / gamma;
    expect(Math.abs(K / 1.1933 - 1)).toBeLessThan(1e-4);
    expect(rotatingBeamLambda(0, gamma, 'lag') - lambda0).toBeCloseTo((K - 1) * gamma, 6);
  });
});

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('spin sweep solved by CalculiX', () => {
  for (const hub of [0, 250])
    it(`hub radius ${hub} mm: unspun point = plain modal case; flap and lag frequencies follow the rotating-beam solution and Southwell`, async () => {
      const plain = await solveCase(`plain-${hub}`, hub, false);
      const swept = await solveCase(`swept-${hub}`, hub, true);
      expect(swept.spin.map((point) => point.rpm)).toEqual([0, ...SPEEDS]);
      swept.modes.forEach((frequency, index) => expect(Math.abs(frequency / (plain.modes[index] ?? 1) - 1)).toBeLessThan(1e-9));
      swept.spin[0]?.frequenciesHz.forEach((frequency, index) => expect(frequency).toBeCloseTo(plain.modes[index] ?? 0, 6));
      const [flap0, lag0] = [plain.modes[0] ?? 0, plain.modes[1] ?? 0];
      note('unspun flap', flap0, ritz(hub, 0, 'flap'));
      note('unspun lag', lag0, ritz(hub, 0, 'lag'));
      for (const point of swept.spin.slice(1)) {
        const [flap, lag] = [point.frequenciesHz[0] ?? 0, point.frequenciesHz[1] ?? 0];
        const exactFlap = ritz(hub, point.rpm, 'flap');
        const exactLag = ritz(hub, point.rpm, 'lag');
        const [low, high] = exactFlap < exactLag ? [exactFlap, exactLag] : [exactLag, exactFlap];
        expect(note(`flap ${point.rpm} rpm hub ${hub}`, flap, low)).toBeLessThan(0.01);
        expect(note(`lag ${point.rpm} rpm hub ${hub}`, lag, high)).toBeLessThan(0.01);
        expect(flap).toBeGreaterThan(flap0);
      }
      if (hub === 0)
        for (const point of swept.spin.slice(1)) {
          const omega = (2 * Math.PI * point.rpm) / 60;
          const flap = point.frequenciesHz[0] ?? 0;
          const southwell = Math.sqrt(flap0 ** 2 + (1.1933 * omega ** 2) / (2 * Math.PI) ** 2);
          expect(note(`Southwell K=1.1933 flap ${point.rpm} rpm`, flap, southwell)).toBeLessThan(0.005);
        }
    }, 300_000);
});
