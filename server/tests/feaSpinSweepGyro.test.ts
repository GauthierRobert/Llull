/**
 * Gyroscopic spin sweep (14 FLL-D34) through real CalculiX 2.21: a rigid block (E x 1000, 20 x 20 x 10 mm, 21.28 kg) on the free end of a light 20 x 20 x 100 mm square shaft (density /1000: the
 * massless-shaft model), clamped at the other end, spun about its axis at 1500, 3000 and 4500 rpm (below the first bending frequency, 91 Hz = 5470 rpm: above it the centrifugal static step of the rotating frame has no stable solution and ccx stops with too many cutbacks, measured at 12000 rpm); hand-built C3D10 tets (2 x 2 x 11 hex cells, no mesher). The two bending families split into
 * forward and backward whirl (translation-dominated ~91 Hz and tilt-dominated ~1.8 kHz); the frequencies seen from the inertial frame (analysis_report data.eigen.spin[].whirl[].inertialHz) are
 * compared with the quartic of rotorWhirlClosedForm.ts (rigid disk on a massless Timoshenko cantilever, Genta 2005 / Lalanne and Ferraris 1998). Tolerance 2 % (measured values:
 * LLULL_SPIN_REPORT when set). The axial and torsional modes carry no whirl (sense none). Skipped without CalculiX.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';
import { TetMesh } from './tetBlockMesh';
import { whirlHz, type RigidBlockOnShaft } from './rotorWhirlClosedForm';

const SIDE = 20;
const SHAFT = 100;
const DISK = 10;
const SPEEDS = [1500, 3000, 4500];
const MODES = 6;
const DISK_DENSITY = 5.32;
const READY = requireTools([['calculix', HAS_CCX]]);

let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-spin-gyro-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

interface Whirl {
  rotatingHz: number;
  inertialHz: number;
  sense: 'forward' | 'backward' | 'none';
  purity: number;
}
interface Eigen {
  spin: { rpm: number; frequenciesHz: number[]; whirl?: Whirl[]; whirlProblem?: string }[];
}

async function solveRotor(gyroscopic: boolean): Promise<{ doc: CadDocument; analysisId: string; eigen: Eigen }> {
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const result = execute(current, name, params, ctx());
    expect(result.rejected, result.summary).not.toBe(true);
    current = result.document;
    return result.affected;
  };
  const first = (name: string, params: Record<string, unknown>): string => step(name, params)[0] ?? '';
  step('set_units', { units: 'mm' });
  const shaft = first('add_box', { size: [SIDE, SIDE, SHAFT], position: [-SIDE / 2, -SIDE / 2, 0], anchor: 'min' });
  const disk = first('add_box', { size: [SIDE, SIDE, DISK], position: [-SIDE / 2, -SIDE / 2, SHAFT], anchor: 'min' });
  const materials: [string, number, number][] = [
    ['shaft', 0.0000078, 210],
    ['disk', DISK_DENSITY, 210000],
  ];
  for (const [name, density, modulus] of materials) {
    step('create_material', { name, density });
    step('add_material_model', {
      material: name,
      id: 'elastic',
      model: { kind: 'elastic_isotropic', E: { value: modulus, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
      basis: 'company',
      source: { citation: 'test input' },
    });
    step('define_constitutive_set', { material: name, set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  }
  step('assign_material', { materialName: 'shaft', entityIds: [shaft] });
  step('assign_material', { materialName: 'disk', entityIds: [disk] });
  const analysisId = first('create_analysis', { name: 'rotor', analysisType: 'modal', modes: MODES, unitSystem: 'N-mm-t-s' });
  for (const entityId of [shaft, disk]) step('set_part_idealization', { analysisId, entityId, idealization: 'solid' });
  const root = first('add_fea_constraint', {
    analysisId,
    name: 'root',
    kind: 'fixed',
    target: { entityId: shaft, facesNear: [[0, 0, 0]] },
  });
  step('set_modal_spin_sweep', { analysisId, axis: [0, 0, 1], point: [0, 0, 0], rpm: SPEEDS, ...(gyroscopic ? { gyroscopic: true } : {}) });
  const mesh = new TetMesh();
  const block = mesh.addBlock([2, 2, 11], [-SIDE / 2, -SIDE / 2, 0], [SIDE, SIDE, SHAFT + DISK]);
  const height = new Map(mesh.nodes.map(([id, , , z]) => [id, z]));
  const centre = (element: number[]): number => element.slice(1, 5).reduce((sum, id) => sum + (height.get(id) ?? 0), 0) / 4;
  const artifact: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: mesh.nodes,
    blocks: [
      { type: 'C3D10', entityId: shaft, elements: block.elements.filter((element) => centre(element) < SHAFT) },
      { type: 'C3D10', entityId: disk, elements: block.elements.filter((element) => centre(element) > SHAFT) },
    ],
    nodeSets: { [`C_${root}`]: block.nodesWhere(([, , k]) => k === 0) },
    faceSets: {},
    targets: {},
  };
  step('record_fe_mesh', { analysisId, summary: meshSummary(artifact, store.put(artifact)) });
  let doc = current;
  const host: FeaHost = {
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, ctx());
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
  const outcome = await runFeaSolve(analysisId, {}, host, { store, hooks: caeHooks, ccx: createCcxRunner({ ...FEA_TOOL_ENV }) });
  expect(outcome.isError, outcome.summary).toBe(false);
  const report = execute(doc, 'analysis_report', { analysisId }, ctx());
  return { doc, analysisId, eigen: (report.data as { eigen: Eigen }).eigen };
}

const MODEL = ((): RigidBlockOnShaft => {
  const mass = DISK_DENSITY * 1e-6 * SIDE * SIDE * DISK;
  return {
    shaft: { E: 210000, nu: 0.3, side: SIDE, length: SHAFT },
    block: { mass, transverse: (mass * (SIDE * SIDE + DISK * DISK)) / 12, polar: (mass * 2 * SIDE * SIDE) / 12, offset: DISK / 2 },
  };
})();

const note = (label: string, fe: number, exact: number): number => {
  const report = process.env['LLULL_SPIN_REPORT'];
  if (report !== undefined) appendFileSync(report, `${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(3)} %\n`);
  return Math.abs(fe / exact - 1);
};

describe.skipIf(READY)('gyroscopic spin sweep of a block on a shaft solved by CalculiX (CORIOLIS)', () => {
  it('forward and backward whirl follow the overhung-disk closed form within 2 %, axial / torsion modes carry no whirl', async () => {
    const solved = await solveRotor(true);
    const spun = solved.eigen.spin.slice(1);
    expect(spun.map((point) => point.rpm)).toEqual(SPEEDS);
    for (const point of spun) {
      expect(point.whirlProblem, `${point.rpm} rpm`).toBeUndefined();
      const modes = point.whirl ?? [];
      expect(modes).toHaveLength(MODES);
      const expected = whirlHz(MODEL, point.rpm);
      const forward = modes
        .filter((mode) => mode.sense === 'forward')
        .map((mode) => mode.inertialHz)
        .sort((a, b) => a - b);
      const backward = modes
        .filter((mode) => mode.sense === 'backward')
        .map((mode) => mode.inertialHz)
        .sort((a, b) => a - b);
      expect(forward).toHaveLength(2);
      expect(backward).toHaveLength(2);
      expect(modes.filter((mode) => mode.sense === 'none')).toHaveLength(2);
      forward.forEach((hz, index) =>
        expect(note(`forward ${index + 1} ${point.rpm} rpm`, hz, expected.forward[index] ?? 1)).toBeLessThan(0.02),
      );
      backward.forEach((hz, index) =>
        expect(note(`backward ${index + 1} ${point.rpm} rpm`, hz, expected.backward[index] ?? 1)).toBeLessThan(0.02),
      );
      // the gyroscopic split itself (forward - backward of the tilt family, a few percent of the frequency) is reproduced within 1.5 %, tighter than the offset of the absolute values
      const split = (forward[1] ?? 0) - (backward[1] ?? 0);
      const exactSplit = (expected.forward[1] ?? 0) - (expected.backward[1] ?? 0);
      expect(note(`tilt split ${point.rpm} rpm`, split, exactSplit)).toBeLessThan(0.015);
      // the tilt-dominated family splits by several percent per 1000 rpm: forward above backward, both sides of the unspun value
      expect((forward[1] ?? 0) > (backward[1] ?? 0)).toBe(true);
    }
  }, 400_000);

  it('without gyroscopic the deck has no CORIOLIS step and the report has no whirl', async () => {
    const solved = await solveRotor(false);
    for (const point of solved.eigen.spin) expect(point.whirl).toBeUndefined();
  }, 400_000);
});
