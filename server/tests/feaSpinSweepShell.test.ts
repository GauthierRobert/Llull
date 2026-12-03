/**
 * Spin sweep of a SHELL plate on real CalculiX 2.21 (14 FLL-D33): hand-built S4 and S8 plate 200 x 40 x 2 mm clamped at x = 0, spun about z, 1500 and 3000 rpm. Pins that a shell part gets a
 * LINEAR static step (NLGEOM with the expanded shell elements stops with `meanrotmpc: MPC has wrong number of terms`, as beams), that the spun shapes are written on every node (expanded
 * nodes: no set can name them), and the measured expansion that WRITTEN_PER_NODE.shell (3) bounds: S4 105 nodes -> 210 written (2.0), S8 85 nodes -> 203 (2.4). Skipped without CalculiX.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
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
import { WRITTEN_PER_NODE } from '@cae/decks/spinSample';

const READY = requireTools([['calculix', HAS_CCX]]);
let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-scratch-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));
const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

async function run(type: 'S4' | 'S8'): Promise<{ nodes: number; written: number | undefined; macs: number[][][]; deck: string }> {
  const kind = 'shell';
  let current: CadDocument = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const result = execute(current, name, params, ctx());
    expect(result.rejected, result.summary).not.toBe(true);
    current = result.document;
    return result.affected;
  };
  const first = (name: string, params: Record<string, unknown>): string => step(name, params)[0] ?? '';
  step('set_units', { units: 'mm' });
  const plate = first('add_box', { size: [200, 40, 2], position: [0, 0, 0], anchor: 'min' });
  step('create_material', { name: 'al', density: 0.0027 });
  step('add_material_model', {
    material: 'al',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: 70, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
    basis: 'company',
    source: { citation: 't' },
  });
  step('define_constitutive_set', { material: 'al', set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'al', entityIds: [plate] });
  const analysisId = first('create_analysis', { name: 's', analysisType: 'modal', modes: 4, unitSystem: 'N-mm-t-s' });
  step('set_part_idealization', { analysisId, entityId: plate, idealization: kind });
  const root = first('add_fea_constraint', {
    analysisId,
    name: 'root',
    kind: 'fixed',
    target: { entityId: plate, facesNear: [[0, 20, kind === 'shell' ? 1 : 0]] },
  });
  step('set_modal_spin_sweep', { analysisId, axis: [0, 0, 1], point: [0, 0, 0], rpm: [1500, 3000] });
  const [nx, ny] = type === 'S8' ? [10, 2] : [20, 4];
  const z = 1;
  const nodes: [number, number, number, number][] = [];
  const elements: number[][] = [];
  if (type === 'S8') {
    const id = new Map<string, number>();
    const at = (i: number, j: number): number => {
      const key = `${i},${j}`;
      let value = id.get(key);
      if (value === undefined) {
        value = nodes.length + 1;
        id.set(key, value);
        nodes.push([value, (200 * i) / (2 * nx), (40 * j) / (2 * ny), z]);
      }
      return value;
    };
    for (let b = 0; b < ny; b += 1)
      for (let a = 0; a < nx; a += 1)
        elements.push([
          b * nx + a + 1,
          at(2 * a, 2 * b),
          at(2 * a + 2, 2 * b),
          at(2 * a + 2, 2 * b + 2),
          at(2 * a, 2 * b + 2),
          at(2 * a + 1, 2 * b),
          at(2 * a + 2, 2 * b + 1),
          at(2 * a + 1, 2 * b + 2),
          at(2 * a, 2 * b + 1),
        ]);
  } else {
    for (let j = 0; j <= ny; j += 1) for (let i = 0; i <= nx; i += 1) nodes.push([j * (nx + 1) + i + 1, (200 * i) / nx, (40 * j) / ny, z]);
    for (let j = 0; j < ny; j += 1)
      for (let i = 0; i < nx; i += 1) {
        const n = j * (nx + 1) + i + 1;
        elements.push([j * nx + i + 1, n, n + 1, n + nx + 2, n + nx + 1]);
      }
  }
  const artifact: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes,
    blocks: [{ type, entityId: plate, elements }],
    nodeSets: { [`C_${root}`]: nodes.filter((node) => node[1] === 0).map((node) => node[0]) },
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
  const report = execute(doc, 'analysis_report', { analysisId }, ctx());
  const eigen = (report.data as { eigen?: { spinMacNodes?: number; spinMac?: number[][][] } }).eigen;
  return { nodes: nodes.length, written: eigen?.spinMacNodes, macs: eigen?.spinMac ?? [], deck: written.text };
}

describe.skipIf(READY)('spin sweep of a shell plate solved by CalculiX', () => {
  for (const type of ['S4', 'S8'] as const)
    it(`${type}: linear static steps, the shapes on every expanded node (at most ${WRITTEN_PER_NODE.shell} per mesh node), the modes paired by MAC`, async () => {
      const measured = await run(type);
      expect(measured.deck).not.toContain('NLGEOM');
      expect(measured.deck).toContain('spun mode shapes of every node');
      const ratio = (measured.written ?? 0) / measured.nodes;
      expect(ratio).toBeGreaterThan(1.9);
      expect(ratio).toBeLessThanOrEqual(WRITTEN_PER_NODE.shell);
      expect(measured.macs).toHaveLength(2);
      for (const matrix of measured.macs) for (const line of matrix) expect(Math.max(...line)).toBeGreaterThan(0.99);
    }, 300_000);
});
