/**
 * Spin sweep (14 FLL-D25) of a SOLID blade through real CalculiX 2.21 with `*STEP, NLGEOM` static steps (the beam test covers the linear-static path): the blade 500 x 40 x 20 mm of
 * feaSpinSweep.test.ts (E 210 GPa, nu 0.3, 7800 kg/m^3, hub 0, spun about z), hand-built C3D10 tets (20 x 4 x 2 hex cells, 6 tets each; no mesher), root face clamped, 1500 and 3000 rpm,
 * against the Ritz rotating-beam solution. Tolerance 1 % (measured 0.58 % at most): the quadratic-tet blade is a 3D model (shear, rotary inertia, 4 x 2 cells over the section), the reference is Euler-Bernoulli;
 * measured values are written to LLULL_SPIN_REPORT when set. Also pins that the `.frd` holds the unspun modes only (a mode beyond `modes` is refused), the Omega = 0 point equals the plain
 * modal solve, and the deck carries NLGEOM. Skipped without CalculiX.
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
import { writeInp } from '@cae/decks/inpWriter';
import { meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';
import { TetMesh } from './tetBlockMesh';
import { rotatingBeamHz } from './rotatingBeamRitz';

const LENGTH = 500;
const WIDTH = 40;
const THICKNESS = 20;
const SPEEDS = [1500, 3000];
const MODES = 2;
const READY = requireTools([['calculix', HAS_CCX]]);

let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-spin-solid-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

async function solveBlade(
  sweep: boolean,
  cells: [number, number, number] = [20, 4, 2],
): Promise<{ doc: CadDocument; analysisId: string; deck: string }> {
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const result = execute(current, name, params, ctx());
    expect(result.rejected, result.summary).not.toBe(true);
    current = result.document;
    return result.affected;
  };
  const first = (name: string, params: Record<string, unknown>): string => step(name, params)[0] ?? '';
  step('set_units', { units: 'mm' });
  const blade = first('add_box', { size: [LENGTH, WIDTH, THICKNESS], position: [0, -WIDTH / 2, -THICKNESS / 2], anchor: 'min' });
  step('create_material', { name: 'st', density: 0.0078 });
  step('add_material_model', {
    material: 'st',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
    basis: 'company',
    source: { citation: 'test input' },
  });
  step('define_constitutive_set', { material: 'st', set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'st', entityIds: [blade] });
  const analysisId = first('create_analysis', { name: 'solid blade', analysisType: 'modal', modes: MODES, unitSystem: 'N-mm-t-s' });
  step('set_part_idealization', { analysisId, entityId: blade, idealization: 'solid' });
  const root = first('add_fea_constraint', {
    analysisId,
    name: 'root',
    kind: 'fixed',
    target: { entityId: blade, facesNear: [[0, 0, 0]] },
  });
  if (sweep) step('set_modal_spin_sweep', { analysisId, axis: [0, 0, 1], point: [0, 0, 0], rpm: SPEEDS });
  const mesh = new TetMesh();
  const block = mesh.addBlock(cells, [0, -WIDTH / 2, -THICKNESS / 2], [LENGTH, WIDTH, THICKNESS]);
  const artifact: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: mesh.nodes,
    blocks: [{ type: 'C3D10', entityId: blade, elements: block.elements }],
    nodeSets: { [`C_${root}`]: block.nodesWhere(([i]) => i === 0) },
    faceSets: {},
    targets: {},
  };
  step('record_fe_mesh', { analysisId, summary: meshSummary(artifact, store.put(artifact)) });
  const written = writeInp(current, analysisId, artifact);
  if (!('text' in written)) throw new Error(JSON.stringify(written));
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
  return { doc, analysisId, deck: written.text };
}

interface Eigen {
  modes: { frequencyHz: number }[];
  spin: { rpm: number; frequenciesHz: number[] }[];
  spinMac?: number[][][];
  spinMacNodes?: number;
}

const eigenOf = (solved: { doc: CadDocument; analysisId: string }): Eigen => {
  const report = execute(solved.doc, 'analysis_report', { analysisId: solved.analysisId }, ctx());
  return (report.data as { eigen: Eigen }).eigen;
};

const note = (label: string, fe: number, exact: number): number => {
  const report = process.env['LLULL_SPIN_REPORT'];
  if (report !== undefined) appendFileSync(report, `${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(3)} %\n`);
  return Math.abs(fe / exact - 1);
};

const ritz = (rpm: number, plane: 'flap' | 'lag'): number =>
  rotatingBeamHz({
    E: 210000,
    rho: 7.8e-9,
    area: WIDTH * THICKNESS,
    inertia: plane === 'flap' ? (WIDTH * THICKNESS ** 3) / 12 : (THICKNESS * WIDTH ** 3) / 12,
    length: LENGTH,
    hub: 0,
    rpm,
    plane,
  });

describe.skipIf(READY)('spin sweep of a solid blade (NLGEOM) solved by CalculiX', () => {
  it('flap and lag follow the rotating-beam solution within 1 %, Omega = 0 equals the plain modal solve, the .frd holds the unspun modes only', async () => {
    const swept = await solveBlade(true);
    expect(swept.deck).toContain('*STEP, NLGEOM');
    expect(swept.deck).toContain('*NODE FILE, FREQUENCY=0');
    expect(swept.deck).toContain('*NODE FILE, NSET=NSPINMAC');
    const { modes, spin, spinMac, spinMacNodes } = eigenOf(swept);
    // all nodes (at most the 2000-node cap): one MAC matrix per speed, the lines keep their shape (flap and lag do not cross here)
    expect(spinMacNodes).toBe(
      swept.deck
        .match(/^\*NODE, NSET=NALL\n([\s\S]*?)^\*ELEMENT/m)?.[1]
        ?.trim()
        .split('\n').length,
    );
    expect(spinMac).toHaveLength(SPEEDS.length);
    for (const matrix of spinMac ?? []) matrix.forEach((line, index) => expect(line[index] ?? 0).toBeGreaterThan(0.99));
    expect(spin.map((point) => point.rpm)).toEqual([0, ...SPEEDS]);
    const plain = eigenOf(await solveBlade(false));
    modes.forEach((mode, index) => expect(Math.abs(mode.frequencyHz / (plain.modes[index]?.frequencyHz ?? 1) - 1)).toBeLessThan(1e-9));
    for (const point of spin) {
      const [flap, lag] = [ritz(point.rpm, 'flap'), ritz(point.rpm, 'lag')];
      const [low, high] = flap < lag ? [flap, lag] : [lag, flap];
      expect(note(`solid mode 1 ${point.rpm} rpm`, point.frequenciesHz[0] ?? 0, low)).toBeLessThan(0.01);
      expect(note(`solid mode 2 ${point.rpm} rpm`, point.frequenciesHz[1] ?? 0, high)).toBeLessThan(0.01);
    }
    const last = execute(swept.doc, 'fea_result_field', { analysisId: swept.analysisId, field: 'u_mag', mode: MODES }, ctx());
    expect(last.rejected, last.summary).not.toBe(true);
    const beyond = execute(swept.doc, 'fea_result_field', { analysisId: swept.analysisId, field: 'u_mag', mode: MODES + 1 }, ctx());
    expect(beyond.rejected, beyond.summary).toBe(true);
  }, 400_000);

  it('a mesh above the node cap writes the spun shapes on 2000 evenly sampled nodes and the MAC still pairs the modes', async () => {
    const swept = await solveBlade(true, [40, 6, 3]);
    const set = swept.deck.match(/^\*NSET, NSET=NSPINMAC\n([\s\S]*?)^\*/m)?.[1] ?? '';
    expect(set.split(/[,\n]/).filter((id) => id.trim() !== '')).toHaveLength(2000);
    const { spinMac, spinMacNodes } = eigenOf(swept);
    expect(spinMacNodes).toBe(2000);
    expect(spinMac).toHaveLength(SPEEDS.length);
    for (const matrix of spinMac ?? []) matrix.forEach((line, index) => expect(line[index] ?? 0).toBeGreaterThan(0.99));
  }, 400_000);
});
