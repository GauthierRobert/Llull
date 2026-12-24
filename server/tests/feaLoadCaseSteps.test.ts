/**
 * Several load cases in one job on expanded elements (audit C-01, C-11), through the real mesher + CalculiX 2.21. Each load case is one *STEP; CalculiX drops
 * the rotational dofs of expanded shell / beam elements when a later step restates *BOUNDARY with OP=NEW, so a clamp became a hinge (shell: the second case
 * deflected several times too much; beam: a singular step). Two equal load cases must give the same answer, the closed form of the first:
 * - strip 150 x 40 x 3 clamped at both ends, E 70 GPa, nu 0.3, pressure 0.1 MPa: w between the wide-plate q (1 - nu^2) L^4 / (384 E I) and the beam value;
 * - cantilever bar 500 x 20 x 20 (E 210 GPa), tip force 1000 N: P L^3 / (3 E I) + P L / (k G A), 2 %.
 * Skipped without llull-mesh or CalculiX.
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { FeResultsArtifact } from '@core/model/analysis';
import { defaultFeArtifactStore } from '../src/fea/artifactStore';
import { feaToolsMissing } from './feaTestSupport';
import { Workspace } from './feaThermomechSupport';

type Step = Record<string, unknown>;

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const NU = 0.3;

const material = (youngGPa: number): Step[] => [
  { command: 'set_units', params: { units: 'mm' } },
  { command: 'create_material', params: { name: 'm', density: 0.0027 } },
  {
    command: 'add_material_model',
    params: {
      material: 'm',
      id: 'elastic',
      model: { kind: 'elastic_isotropic', E: { value: youngGPa, unit: 'GPa' }, nu: { value: NU, unit: '1' } },
      basis: 'company',
      source: { citation: 'test input' },
    },
  },
  { command: 'define_constitutive_set', params: { material: 'm', set: { id: 'set', elastic: 'elastic' }, makeDefault: true } },
];

const analysis = (size: number[], idealization: 'shell' | 'beam'): Step[] => [
  { command: 'add_box', params: { size, position: [0, 0, 0], anchor: 'min' }, as: 'part' },
  { command: 'assign_material', params: { materialName: 'm', entityIds: ['$part'] } },
  { command: 'create_analysis', params: { name: 'cases', analysisType: 'static' }, as: 'an' },
  { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$part', idealization } },
];

const fixed = (name: string, point: number[]): Step => ({
  command: 'add_fea_constraint',
  params: { analysisId: '$an', name, kind: 'fixed', target: { entityId: '$part', facesNear: [point] } },
});

/** The peak |U3| over the nodes, one value per load case. */
async function peaks(name: string, steps: Step[]): Promise<number[]> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(steps));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  const meshed = await session.cli('fea_mesh', `analysisId=${analysisId}`);
  expect(meshed.code, String(meshed.json['summary'])).toBe(0);
  const results = defaultFeArtifactStore().get(await session.solve(analysisId)) as FeResultsArtifact;
  return results.steps.map((step) => {
    const field = step.fields['DISP'];
    const index = field?.components.indexOf('D3') ?? -1;
    return Math.max(...Object.values(field?.values ?? {}).map((row) => Math.abs(row[index] ?? 0)));
  });
}

describe.skipIf(feaToolsMissing())('two load cases on shells and beams (ccx 2.21)', () => {
  it('a shell strip clamped at both ends deflects the same in both cases', async () => {
    const [length, width, thickness] = [150, 40, 3];
    const pressure = (loadCase: string): Step => ({
      command: 'add_fea_load',
      params: {
        analysisId: '$an',
        name: loadCase,
        loadCase,
        kind: 'pressure',
        magnitude: 0.1,
        target: { entityId: '$part', facesNear: [[length / 2, width / 2, thickness]] },
      },
    });
    const [first = 0, second = 0] = await peaks('strip', [
      ...material(70),
      ...analysis([length, width, thickness], 'shell'),
      fixed('left', [0, width / 2, thickness / 2]),
      fixed('right', [length, width / 2, thickness / 2]),
      pressure('one'),
      pressure('two'),
      { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: 5, order: 2, elementFamily: 'shell_quad' } },
    ]);
    const beam = (0.1 * length ** 4) / (384 * 70000 * (thickness ** 3 / 12));
    expect(first).toBeGreaterThan(beam * (1 - NU ** 2));
    expect(first).toBeLessThan(beam * 1.02);
    expect(second / first).toBeCloseTo(1, 6);
  }, 300_000);

  it('a clamped beam solves both cases with the cantilever closed form', async () => {
    const [length, side] = [500, 20];
    const force = (loadCase: string): Step => ({
      command: 'add_fea_load',
      params: {
        analysisId: '$an',
        name: loadCase,
        loadCase,
        kind: 'force',
        vector: [0, 0, -1000],
        target: { entityId: '$part', facesNear: [[length, side / 2, side / 2]] },
      },
    });
    const [first = 0, second = 0] = await peaks('bar', [
      ...material(210),
      ...analysis([length, side, side], 'beam'),
      fixed('root', [0, side / 2, side / 2]),
      force('one'),
      force('two'),
      { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: 25, order: 2 } },
    ]);
    const shear = 210000 / (2 * (1 + NU));
    const exact = (1000 * length ** 3) / (3 * 210000 * (side ** 4 / 12)) + (1000 * length) / ((5 / 6) * shear * side ** 2);
    expect(Math.abs(first / exact - 1)).toBeLessThan(0.02);
    expect(second / first).toBeCloseTo(1, 6);
  }, 300_000);
});
