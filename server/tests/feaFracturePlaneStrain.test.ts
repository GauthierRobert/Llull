/**
 * ENG-5 plane strain through the real CalculiX 2.21 (no mesher): a single-edge-cracked strip in plane strain (CPE8, hand-built structured mesh with the crack
 * seamed by duplicate nodes on its two faces) goes through the real deck writer, `runFeaSolve` and `compute_k_from_fe`. Handbook: Tada, Paris & Irwin, uniform tension
 * of a long strip, K = beta sigma sqrt(pi a), beta(a/b = 0.5) = 2.8266 (Tada form) / 2.8291 (polynomial), 0.5 % (docs/physics/08-fracture-damage-tolerance/validation/
 * sources.md S2, k_solutions_table.csv); the plane-strain NAFEMS R0020 2.1 set-up (S4: b = 20 mm, a/b = 0.5, E 207 GPa, nu 0.3, 100 MPa as a statically equivalent end force with an equal nodal split, not a consistent traction: Saint-Venant at h/b = 2) is the geometry,
 * with the strip made long (h/b = 2) so the stress-controlled closed form applies. Skipped without ccx.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { analysisInputHash } from '@cae/hash/inputHash';
import { parseFrd } from '@cae/results/frdReader';
import { meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';

const WIDTH = 20;
const HALF_LENGTH = 40;
const CRACK = 10;
const SIGMA = 100;
const ALPHA = 12e-6;
const THICKNESS = 1;
/** Tada form of the single-edge-crack factor at a/b = 0.5 (S2, k_solutions_table.csv: 2.82658; polynomial 2.82913). */
const BETA = 2.82658060837;
const K_HANDBOOK = BETA * SIGMA * Math.sqrt(Math.PI * CRACK * 1e-3);
const source = { citation: 'NAFEMS R0020 2.1 geometry as restated in sources.md S4 (test input, not a material claim)' };

/** Cell edges from `centre` to `end` (inclusive): `size` for `uniform` cells, then growing by 1.5, rescaled to land on `end`. */
function edges(centre: number, end: number, size: number, uniform: number): number[] {
  const distance = Math.abs(end - centre);
  const steps: number[] = [];
  let total = 0;
  for (let k = 0; total < distance - 1e-9; k += 1) {
    const step = size * 1.5 ** Math.max(0, k - uniform);
    steps.push(step);
    total += step;
  }
  const scale = distance / total;
  let position = 0;
  return [0, ...steps.map((step) => (position += step * scale))].map((offset) => centre + Math.sign(end - centre) * offset);
}

const lattice = (corners: readonly number[]): number[] =>
  corners.flatMap((value, index) => (index === 0 ? [value] : [((corners[index - 1] ?? value) + value) / 2, value]));

interface Strip {
  readonly nodes: FeMeshArtifact['nodes'];
  readonly elements: number[][];
  readonly bottom: readonly number[];
  readonly top: readonly number[];
  readonly bottomLeft: number;
  readonly bottomRight: number;
}

/** CPE8 mesh of the strip [0, WIDTH] x [-HALF_LENGTH, HALF_LENGTH], cells of `size` around the tip (CRACK, 0), the crack on y = 0, x < CRACK seamed. */
function stripMesh(size: number): Strip {
  const xs = lattice([...edges(CRACK, 0, size, 8).reverse(), ...edges(CRACK, WIDTH, size, 8).slice(1)]);
  const ys = lattice([...edges(0, -HALF_LENGTH, size, 8).reverse(), ...edges(0, HALF_LENGTH, size, 8).slice(1)]);
  const zero = (ys.length - 1) / 2;
  const tipColumn = xs.findIndex((x) => Math.abs(x - CRACK) < 1e-9);
  const ids = new Map<string, number>();
  const nodes: [number, number, number, number][] = [];
  const node = (i: number, j: number, side: 1 | -1): number => {
    const seam = j === zero && i < tipColumn;
    const key = `${i},${j},${seam ? side : 0}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      ids.set(key, id);
      nodes.push([id, xs[i] ?? 0, ys[j] ?? 0, 0]);
    }
    return id;
  };
  const elements: number[][] = [];
  for (let cj = 0; cj < (ys.length - 1) / 2; cj += 1)
    for (let ci = 0; ci < (xs.length - 1) / 2; ci += 1) {
      const side: 1 | -1 = 2 * cj >= zero ? 1 : -1;
      const at = (di: number, dj: number): number => node(2 * ci + di, 2 * cj + dj, side);
      elements.push([elements.length + 1, at(0, 0), at(2, 0), at(2, 2), at(0, 2), at(1, 0), at(2, 1), at(1, 2), at(0, 1)]);
    }
  const row = (j: number): number[] => xs.map((_, i) => node(i, j, 1));
  return { nodes, elements, bottom: row(0), top: row(ys.length - 1), bottomLeft: node(0, 0, 1), bottomRight: node(xs.length - 1, 0, 1) };
}

let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-fracture-ccx-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const run = (
  doc: CadDocument,
  name: string,
  params: Record<string, unknown>,
): { doc: CadDocument; affected: string[]; summary: string } => {
  const result = execute(doc, name, params, { ...defaultContext(), feaArtifacts: store });
  expect(result.rejected, result.summary).not.toBe(true);
  return { doc: result.document, affected: result.affected, summary: result.summary };
};

/** The plane-strain document of the strip with its hand-built CPE8 mesh stored and recorded. */
function stripDocument(size: number): { doc: CadDocument; analysisId: string; mesh: FeMeshArtifact; boxId: string } {
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const done = run(current, name, params);
    current = done.doc;
    return done.affected;
  };
  step('set_units', { units: 'mm' });
  const boxId = step('add_box', { size: [WIDTH, 2 * HALF_LENGTH, THICKNESS], position: [0, -HALF_LENGTH, 0], anchor: 'min' })[0] ?? '';
  step('create_material', { name: 'steel', density: 0.0078, color: '#9aa0a6', metalness: 1, roughness: 0.4 });
  step('add_material_model', {
    material: 'steel',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: 207, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
    basis: 'company',
    source,
  });
  step('define_constitutive_set', { material: 'steel', set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'steel', entityIds: [boxId] });
  const analysisId = step('create_analysis', { name: 'sent', analysisType: 'static', unitSystem: 'N-mm-t-s', solver: 'calculix' })[0] ?? '';
  step('set_part_idealization', {
    analysisId,
    entityId: boxId,
    idealization: 'plane_strain',
    thickness: THICKNESS,
    sourceFacesNear: [[WIDTH / 2, 0, 0]],
  });
  const force = (name: string, sign: number, y: number): string =>
    step('add_fea_load', {
      analysisId,
      name,
      kind: 'force',
      loadCase: 'LC1',
      category: 'limit',
      target: { entityId: boxId, facesNear: [[WIDTH / 2, y, THICKNESS / 2]] },
      vector: [0, sign * SIGMA * WIDTH * THICKNESS, 0],
      distribution: 'total',
    })[0] ?? '';
  const [pull, push] = [force('top', 1, HALF_LENGTH), force('bottom', -1, -HALF_LENGTH)];
  const pin =
    step('add_fea_constraint', {
      analysisId,
      name: 'pin',
      kind: 'fixed',
      target: { entityId: boxId, facesNear: [[0, -HALF_LENGTH, THICKNESS / 2]] },
    })[0] ?? '';
  const roller =
    step('add_fea_constraint', {
      analysisId,
      name: 'roller',
      kind: 'displacement',
      dofs: { uy: 0 },
      target: { entityId: boxId, facesNear: [[WIDTH, -HALF_LENGTH, THICKNESS / 2]] },
    })[0] ?? '';
  const grid = stripMesh(size);
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: grid.nodes,
    blocks: [{ type: 'CPE8', entityId: boxId, elements: grid.elements }],
    nodeSets: {
      [`L_${pull}`]: [...grid.top],
      [`L_${push}`]: [...grid.bottom],
      [`C_${pin}`]: [grid.bottomLeft],
      [`C_${roller}`]: [grid.bottomRight],
    },
    faceSets: {},
    targets: {},
  };
  const meshHash = store.put(mesh);
  step('record_fe_mesh', { analysisId, summary: meshSummary(mesh, meshHash) });
  return { doc: current, analysisId, mesh, boxId };
}

async function solve(size: number): Promise<{ doc: CadDocument; analysisId: string; ccxSeconds: number }> {
  const strip = stripDocument(size);
  let doc = strip.doc;
  const host: FeaHost = {
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, { ...defaultContext(), feaArtifacts: store });
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
  const deck = writeInp(doc, strip.analysisId, strip.mesh);
  if ('code' in deck) throw new Error(deck.message);
  expect(deck.text).toContain('TYPE=CPE8');
  const started = Date.now();
  const outcome = await runFeaSolve(strip.analysisId, {}, host, { store, hooks: caeHooks, ccx: createCcxRunner({ ...FEA_TOOL_ENV }) });
  expect(outcome.isError, outcome.summary).toBe(false);
  return { doc, analysisId: strip.analysisId, ccxSeconds: (Date.now() - started) / 1000 };
}

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

describe.skipIf(requireTools([['calculix', HAS_CCX]]))(
  'compute_k_from_fe on a real CalculiX plane-strain solve (single-edge-cracked strip)',
  () => {
    it('K_I matches the Tada closed form at two mesh sizes, converging, and J = K^2 (1 - nu^2) / E', async () => {
      const results: { size: number; KI: number; spread: number; J: number }[] = [];
      for (const size of [1, 0.5]) {
        const solved = await solve(size);
        const result = execute(solved.doc, 'compute_k_from_fe', { analysisId: solved.analysisId, tip: { x: CRACK, y: 0 } }, ctx());
        expect(result.rejected, result.summary).not.toBe(true);
        const out = result.data as Record<string, number | string>;
        expect(out['state']).toBe('plane_strain');
        expect(Math.abs(Number(out['KIIMPaSqrtM'])) / K_HANDBOOK).toBeLessThan(0.01);
        results.push({ size, KI: Number(out['KIMPaSqrtM']), spread: Number(out['ringSpreadPct']), J: Number(out['J_NPerM']) });
      }
      for (const entry of results) {
        expect(entry.J / (((entry.KI ** 2 * (1 - 0.09)) / 207000) * 1e6) - 1).toBeCloseTo(0, 6);
        console.warn(
          `plane strain SENT a/b 0.5: h = ${entry.size} mm, K_I = ${entry.KI.toFixed(4)} vs ${K_HANDBOOK.toFixed(4)} (${((entry.KI / K_HANDBOOK - 1) * 100).toFixed(2)} %), spread ${entry.spread.toFixed(2)} %`,
        );
      }
      const [coarse, fine] = results;
      const [coarseError, fineError] = [Math.abs((coarse?.KI ?? 0) / K_HANDBOOK - 1), Math.abs((fine?.KI ?? 0) / K_HANDBOOK - 1)];
      // quadratic elements without quarter-point tip elements: the error falls about linearly with h (measured 2.6 % -> 1.3 %), not the 0.5 % of the closed form
      expect(coarseError).toBeLessThan(0.03);
      expect(fineError).toBeLessThan(0.016);
      expect(coarseError / fineError).toBeGreaterThan(1.6);
      // first-order Richardson extrapolation of the two meshes reaches the handbook value within its own 0.5 % accuracy
      const extrapolated = 2 * (fine?.KI ?? 0) - (coarse?.KI ?? 0);
      expect(Math.abs(extrapolated / K_HANDBOOK - 1)).toBeLessThan(0.005);
    }, 120_000);

    it('CalculiX CPE4 under a uniform dT expands by (1 + nu) alpha dT (not alpha dT) with sigma_zz = -E alpha dT: the eigenstrain the integral subtracts', async () => {
      const jobDirectory = mkdtempSync(path.join(directory, 'thermal-'));
      const deck = [
        '*NODE\n1,0,0,0\n2,1,0,0\n3,1,1,0\n4,0,1,0',
        '*ELEMENT, TYPE=CPE4, ELSET=E\n1,1,2,3,4',
        `*MATERIAL, NAME=M\n*ELASTIC\n207000,0.3\n*EXPANSION, ZERO=20\n${ALPHA}`,
        '*SOLID SECTION, ELSET=E, MATERIAL=M\n1.',
        '*INITIAL CONDITIONS, TYPE=TEMPERATURE\n1,20\n2,20\n3,20\n4,20',
        '*BOUNDARY\n1,1,2\n2,2,2\n4,1,1',
        '*STEP\n*STATIC\n*TEMPERATURE\n1,120\n2,120\n3,120\n4,120\n*NODE FILE\nU\n*EL FILE\nS\n*END STEP',
      ].join('\n');
      writeFileSync(path.join(jobDirectory, 'job.inp'), `${deck}\n`);
      const ran = await createCcxRunner({ ...FEA_TOOL_ENV }).run(jobDirectory, 'job', 60_000);
      expect(ran.exitCode, ran.log).toBe(0);
      const steps = parseFrd(readFileSync(path.join(jobDirectory, 'job.frd'), 'utf8'));
      const corner = steps[0]?.fields['DISP']?.values['2'];
      expect(corner?.[0]).toBeCloseTo((1 + 0.3) * ALPHA * 100, 9);
      const stress = steps[0]?.fields['STRESS']?.values['1'];
      expect((stress?.[2] ?? 0) / (-207000 * ALPHA * 100)).toBeCloseTo(1, 4);
      expect(Math.abs(stress?.[0] ?? 1)).toBeLessThan(1e-6);
    });
  },
);
