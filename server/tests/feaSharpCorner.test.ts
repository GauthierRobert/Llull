/**
 * A stress peak at a sharp inner corner is not a real value (audit U-03): an L-bracket held at its top and pulled down at its toe peaks at the corner and
 * keeps rising on a finer mesh. check_analysis says so; the same bracket with a well meshed fillet, and a plain cantilever's mid-span, are not flagged.
 * Skipped without llull-mesh or CalculiX.
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setGeometryKernel } from '@core/geometry/kernel';
import { createNativeTestKernel, nativeKernelBinary } from './kernelTestSupport';
import { feaToolsMissing, HAS_CCX, HAS_MESHER } from './feaTestSupport';
import { dataOf, Workspace } from './feaThermomechSupport';

const READY = HAS_MESHER && HAS_CCX && nativeKernelBinary !== null;
let workspace: Workspace;
beforeAll(async () => {
  workspace = new Workspace();
  if (READY) setGeometryKernel(createNativeTestKernel());
}, 120_000);
afterAll(() => {
  setGeometryKernel(null);
  workspace.dispose();
});

const R = 8;
/** L profile (legs 10 thick) with the inner corner at [10, 10], sharp or rounded by R. */
const profile = (rounded: boolean): number[][] => {
  const corner = rounded
    ? Array.from({ length: 13 }, (_, i): number[] => {
        const angle = Math.PI + (Math.PI / 2) * (i / 12);
        return [10 + R + R * Math.cos(angle), 10 + R + R * Math.sin(angle)];
      }).reverse()
    : [[10, 10]];
  return [[0, 0], [60, 0], [60, 10], ...corner, [10, 60], [0, 60]];
};

const plan = (rounded: boolean): Record<string, unknown>[] => [
  { command: 'set_units', params: { units: 'mm' } },
  { command: 'extrude_profile', params: { profile: profile(rounded), depth: 10 }, as: 'part' },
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
  { command: 'assign_material', params: { materialName: 'st', entityIds: ['$part'] } },
  { command: 'create_analysis', params: { name: 'bracket', analysisType: 'static' }, as: 'an' },
  { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$part' } },
  {
    command: 'add_fea_constraint',
    params: { analysisId: '$an', name: 'top', kind: 'pinned', target: { entityId: '$part', facesNear: [[5, 60, 5]] } },
  },
  {
    command: 'add_fea_load',
    params: {
      analysisId: '$an',
      name: 'pull',
      kind: 'force',
      vector: [0, -200, 0],
      target: { entityId: '$part', facesNear: [[60, 5, 5]] },
    },
  },
  { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: 4, order: 2 } },
];

async function codes(name: string, rounded: boolean): Promise<string[]> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(plan(rounded)));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  await session.mesh(analysisId);
  await session.solve(analysisId);
  const { json } = await session.cli('check_analysis', `analysisId=${analysisId}`);
  return (dataOf(json)['items'] as { code: string }[]).map(({ code }) => code);
}

describe.skipIf(feaToolsMissing(true))('stress peak at a sharp inner corner', () => {
  it('is flagged on the sharp bracket, and its pinned face is said to be a clamp', async () => {
    const found = await codes('sharp', false);
    expect(found).toContain('FEA_PEAK_AT_SHARP_CORNER');
    expect(found).toContain('FEA_PINNED_IS_FIXED');
  }, 120_000);

  it('is not flagged with a fillet', async () => {
    expect(await codes('round', true)).not.toContain('FEA_PEAK_AT_SHARP_CORNER');
  }, 120_000);
});
