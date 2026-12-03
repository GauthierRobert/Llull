/**
 * ENG-5 orthotropic stiffness through the real CalculiX 2.21 (no mesher): a centre-cracked plate (CPS8 / CPE8, hand-built structured mesh, the crack seamed by
 * duplicate nodes on its faces) in an orthotropic material under remote tension goes through the real deck writer, `runFeaSolve` and `compute_k_from_fe`.
 * Measured (K_I vs the reference): aligned axes -0.12 % / +0.01 % / -0.12 % (plane stress E_x 60 / E_y 20 GPa, E_x 20 / E_y 60 GPa, plane strain), rotated 30 / -60 degrees -0.07 % / -0.11 %,
 * K_II / K_ref <= 2e-5 aligned and <= 8e-4 rotated, ring spread <= 0.05 %.
 * Reference: an infinite plate with a crack of half-length a under remote sigma_yy only has K_I = sigma sqrt(pi a), K_II = 0 for ANY rectilinear anisotropy and
 * orientation of the material axes (Sih, Paris & Irwin 1965: the stress intensity factors of a stress-loaded crack do not depend on the elastic constants);
 * the finite width 2W adds the isotropic Feddersen factor sqrt(sec(pi a / 2W)) = 1.0031 at a / W = 0.05 (the measured agreement, 0.12 % at worst, bounds the difference of the orthotropic finite-width correction from it).
 * A uniform end traction on the graded mesh needs consistent nodal forces (the writer's equal nodal split over-loads the finely meshed centre: +6 % to +44 % here), so the runner also replaces the `*CLOAD` block.
 * The deck writer does not write an orthotropic stiffness yet: the test solves with the writer's deck whose `*ELASTIC` card (and, for rotated axes, `*ORIENTATION`) the
 * runner replaces by the orthotropic constants, then re-records the results against the document that carries them. Skipped without ccx.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { outOfPlaneCoupling } from '@cae/fracture/orthotropicPlane';
import { parseFrd } from '@cae/results/frdReader';
import { writeInp } from '@cae/decks/inpWriter';
import { analysisInputHash } from '@cae/hash/inputHash';
import { resultsSummary, meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';

const HALF_WIDTH = 20;
const HALF_HEIGHT = 40;
const HALF_CRACK = 1;
const SIGMA = 100;
const THICKNESS = 1;
const CELL = 0.1;
/** K_I = sigma sqrt(pi a) with the Feddersen finite-width factor (a / W = 0.05); lengths in mm, K in MPa sqrt(mm). */
const K_REFERENCE = SIGMA * Math.sqrt(Math.PI * HALF_CRACK) * Math.sqrt(1 / Math.cos((Math.PI * HALF_CRACK) / (2 * HALF_WIDTH)));
const source = { citation: 'test input, not a material claim' };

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

interface Plate {
  readonly nodes: FeMeshArtifact['nodes'];
  readonly elements: number[][];
  readonly bottom: readonly number[];
  readonly top: readonly number[];
  readonly bottomLeft: number;
  readonly bottomRight: number;
}

/** Quadratic plate [-W, W] x [-H, H], cells of CELL at both tips (+-a, 0), the crack on y = 0, |x| < a seamed. */
function plateMesh(): Plate {
  const right = [...edges(HALF_CRACK, 0, CELL, 8).reverse(), ...edges(HALF_CRACK, HALF_WIDTH, CELL, 8).slice(1)];
  const xs = lattice([...right.map((x) => -x).reverse(), ...right.slice(1)]);
  const up = edges(0, HALF_HEIGHT, CELL, 8);
  const ys = lattice([...up.map((y) => -y).reverse(), ...up.slice(1)]);
  const zero = (ys.length - 1) / 2;
  const ids = new Map<string, number>();
  const nodes: [number, number, number, number][] = [];
  const node = (i: number, j: number, side: 1 | -1): number => {
    const x = xs[i] ?? 0;
    const seam = j === zero && Math.abs(x) < HALF_CRACK - 1e-9;
    const key = `${i},${j},${seam ? side : 0}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      ids.set(key, id);
      nodes.push([id, x, ys[j] ?? 0, 0]);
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
  directory = mkdtempSync(path.join(tmpdir(), 'llull-fracture-ortho-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

const run = (doc: CadDocument, name: string, params: Record<string, unknown>): { doc: CadDocument; affected: string[] } => {
  const result = execute(doc, name, params, ctx());
  expect(result.rejected, result.summary).not.toBe(true);
  return { doc: result.document, affected: result.affected };
};

type Constants = { E1: number; E2: number; E3: number; nu12: number; nu13: number; nu23: number; G12: number; G13: number; G23: number };

/** Plane-stress / plane-strain document of the plate with its CPS8 / CPE8 mesh: an isotropic default set (what the writer can write) and an extra orthotropic set. */
function plateDocument(
  state: 'plane_stress' | 'plane_strain',
  constants: Constants,
): { doc: CadDocument; analysisId: string; mesh: FeMeshArtifact; plate: Plate } {
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const done = run(current, name, params);
    current = done.doc;
    return done.affected;
  };
  step('set_units', { units: 'mm' });
  const boxId =
    step('add_box', { size: [2 * HALF_WIDTH, 2 * HALF_HEIGHT, THICKNESS], position: [-HALF_WIDTH, -HALF_HEIGHT, 0], anchor: 'min' })[0] ??
    '';
  step('create_material', { name: 'plate', density: 0.0078, color: '#9aa0a6', metalness: 1, roughness: 0.4 });
  const quantity = (value: number, unit: string): { value: number; unit: string } => ({ value, unit });
  step('add_material_model', {
    material: 'plate',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: quantity(207, 'GPa'), nu: quantity(0.3, '1') },
    basis: 'company',
    source,
  });
  step('add_material_model', {
    material: 'plate',
    id: 'ortho',
    model: {
      kind: 'elastic_orthotropic',
      E1: quantity(constants.E1, 'MPa'),
      E2: quantity(constants.E2, 'MPa'),
      E3: quantity(constants.E3, 'MPa'),
      nu12: quantity(constants.nu12, '1'),
      nu13: quantity(constants.nu13, '1'),
      nu23: quantity(constants.nu23, '1'),
      G12: quantity(constants.G12, 'MPa'),
      G13: quantity(constants.G13, 'MPa'),
      G23: quantity(constants.G23, 'MPa'),
    },
    basis: 'company',
    source,
  });
  step('define_constitutive_set', { material: 'plate', set: { id: 'set', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'plate', entityIds: [boxId] });
  const analysisId = step('create_analysis', { name: 'cct', analysisType: 'static', unitSystem: 'N-mm-t-s', solver: 'calculix' })[0] ?? '';
  step('set_part_idealization', { analysisId, entityId: boxId, idealization: state, thickness: THICKNESS, sourceFacesNear: [[0, 0, 0]] });
  const force = (name: string, sign: number, y: number): string =>
    step('add_fea_load', {
      analysisId,
      name,
      kind: 'force',
      loadCase: 'LC1',
      category: 'limit',
      target: { entityId: boxId, facesNear: [[0, y, THICKNESS / 2]] },
      vector: [0, sign * SIGMA * 2 * HALF_WIDTH * THICKNESS, 0],
      distribution: 'total',
    })[0] ?? '';
  const [pull, push] = [force('top', 1, HALF_HEIGHT), force('bottom', -1, -HALF_HEIGHT)];
  const pin =
    step('add_fea_constraint', {
      analysisId,
      name: 'pin',
      kind: 'fixed',
      target: { entityId: boxId, facesNear: [[-HALF_WIDTH, -HALF_HEIGHT, THICKNESS / 2]] },
    })[0] ?? '';
  const roller =
    step('add_fea_constraint', {
      analysisId,
      name: 'roller',
      kind: 'displacement',
      dofs: { uy: 0 },
      target: { entityId: boxId, facesNear: [[HALF_WIDTH, -HALF_HEIGHT, THICKNESS / 2]] },
    })[0] ?? '';
  const grid = plateMesh();
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: grid.nodes,
    blocks: [{ type: state === 'plane_strain' ? 'CPE8' : 'CPS8', entityId: boxId, elements: grid.elements }],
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
  return { doc: current, analysisId, mesh, plate: grid };
}

/** Consistent nodal forces of the uniform traction on the top / bottom rows (corner L / 6, mid-side 4 L / 6 of each quadratic edge): the writer splits a total force equally over the nodes, which loads the graded mesh unevenly. */
function consistentLoads(deck: string, plate: Plate): string {
  const weights = new Map<number, number>();
  for (const row of [plate.top, plate.bottom])
    for (let k = 0; k + 2 < row.length; k += 2) {
      const [a, m, b] = [row[k] ?? 0, row[k + 1] ?? 0, row[k + 2] ?? 0];
      const length = Math.abs((plate.nodes[b - 1]?.[1] ?? 0) - (plate.nodes[a - 1]?.[1] ?? 0));
      for (const [id, share] of [
        [a, 1 / 6],
        [m, 4 / 6],
        [b, 1 / 6],
      ] as const)
        weights.set(id, (weights.get(id) ?? 0) + share * length);
    }
  const top = new Set(plate.top);
  const lines = [...weights].map(([id, weight]) => `${id},2,${(top.has(id) ? 1 : -1) * SIGMA * THICKNESS * weight}`);
  const replaced = deck.replace(/(\*CLOAD[^\n]*\n)(?:[^*\n][^\n]*\n)*/, `$1${lines.join('\n')}\n`);
  expect(replaced).not.toBe(deck);
  return replaced;
}

/** The writer's `*ELASTIC` card replaced by the orthotropic engineering constants; rotated axes through `*ORIENTATION` and the section's ORIENTATION. */
function orthotropicDeck(deck: string, c: Constants, angleDeg: number): string {
  const cards = `*ELASTIC,TYPE=ENGINEERING CONSTANTS\n${[c.E1, c.E2, c.E3, c.nu12, c.nu13, c.nu23, c.G12, c.G13].join(',')}\n${c.G23}\n`;
  const replaced = deck.replace(/\*ELASTIC\n[^\n]*\n/, cards);
  expect(replaced).not.toBe(deck);
  if (angleDeg === 0) return replaced;
  const psi = (angleDeg * Math.PI) / 180;
  const [cs, sn] = [Math.cos(psi), Math.sin(psi)];
  const orientation = `*ORIENTATION,NAME=OR1,SYSTEM=RECTANGULAR\n${cs},${sn},0,${-sn},${cs},0\n`;
  const section = replaced.replace(/(\*SOLID SECTION[^\n]*)/, '$1,ORIENTATION=OR1');
  expect(section).not.toBe(replaced);
  return section.replace(/\*MATERIAL/, `${orientation}*MATERIAL`);
}

interface Solved {
  readonly orthotropic: CadDocument;
  readonly analysisId: string;
}

/** Solve with the orthotropic deck, then record the results against the document whose default set is the orthotropic one. */
async function solve(state: 'plane_stress' | 'plane_strain', constants: Constants, angleDeg: number): Promise<Solved> {
  const plate = plateDocument(state, constants);
  let doc = plate.doc;
  const host: FeaHost = {
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, ctx());
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
  const deck = writeInp(doc, plate.analysisId, plate.mesh);
  if ('code' in deck) throw new Error(deck.message);
  expect(deck.text).toContain(state === 'plane_strain' ? 'TYPE=CPE8' : 'TYPE=CPS8');
  const base = createCcxRunner({ ...FEA_TOOL_ENV });
  const ccx: typeof base = {
    ...base,
    run: async (jobDirectory, job, timeoutMs, threads) => {
      const file = path.join(jobDirectory, `${job}.inp`);
      writeFileSync(file, orthotropicDeck(consistentLoads(readFileSync(file, 'utf8'), plate.plate), constants, angleDeg));
      return base.run(jobDirectory, job, timeoutMs, threads);
    },
  };
  const outcome = await runFeaSolve(plate.analysisId, {}, host, { store, hooks: caeHooks, ccx });
  expect(outcome.isError, outcome.summary).toBe(false);
  const record = doc.analysis?.cases[plate.analysisId]?.results;
  const stored = record === undefined ? null : store.get(record.resultsHash);
  if (stored === null || stored.kind !== 'fe_results') throw new Error('results not stored');
  let swapped = run(doc, 'define_constitutive_set', { material: 'plate', set: { id: 'oset', elastic: 'ortho' }, makeDefault: true }).doc;
  const analysisCase = swapped.analysis?.cases[plate.analysisId];
  if (angleDeg !== 0 && swapped.analysis !== undefined && analysisCase !== undefined) {
    // material axes of a stiffness are only recorded by the thermo-mechanical set-up (`set_material_orientation`, thermo_static cases): the case is retyped for the K read-back
    const psi = (angleDeg * Math.PI) / 180;
    const orientation = { axis1: [Math.cos(psi), Math.sin(psi), 0], axis2: [-Math.sin(psi), Math.cos(psi), 0] } as const;
    const thermomech = {
      referenceTemperature: { value: 20, unit: 'degC' },
      temperatureScale: 'degC',
      loadCaseName: 'LC1',
      orientations: { [Object.keys(swapped.entities)[0] ?? '']: orientation },
    } as unknown as NonNullable<typeof analysisCase.thermomech>;
    swapped = {
      ...swapped,
      analysis: {
        ...swapped.analysis,
        cases: { ...swapped.analysis.cases, [plate.analysisId]: { ...analysisCase, type: 'thermo_static', thermomech } },
      },
    };
  }
  const moved: FeResultsArtifact = { ...stored, inputHash: analysisInputHash(swapped, plate.analysisId, 'full') };
  const movedHash = store.put(moved);
  swapped = run(swapped, 'record_fea_results', {
    analysisId: plate.analysisId,
    summary: resultsSummary(swapped, plate.analysisId, plate.mesh, moved, movedHash),
  }).doc;
  return { orthotropic: swapped, analysisId: plate.analysisId };
}

const kOf = (doc: CadDocument, analysisId: string, tip: number): { KI: number; KII: number; spread: number; J: number } => {
  const result = execute(doc, 'compute_k_from_fe', { analysisId, tip: { x: tip, y: 0 }, crackAngleDeg: tip > 0 ? 0 : 180 }, ctx());
  expect(result.rejected, result.summary).not.toBe(true);
  const data = result.data as Record<string, number>;
  return {
    KI: Number(data['KIMPaSqrtM']) * Math.sqrt(1000),
    KII: Number(data['KIIMPaSqrtM']) * Math.sqrt(1000),
    spread: Number(data['ringSpreadPct']),
    J: Number(data['J_NPerM']),
  };
};

const SOFT_ACROSS: Constants = { E1: 60000, E2: 20000, E3: 20000, nu12: 0.3, nu13: 0.3, nu23: 0.3, G12: 8000, G13: 8000, G23: 7000 };
const STIFF_ACROSS: Constants = { E1: 20000, E2: 60000, E3: 20000, nu12: 0.1, nu13: 0.3, nu23: 0.3, G12: 8000, G13: 8000, G23: 7000 };

describe.skipIf(requireTools([['calculix', HAS_CCX]]))(
  'compute_k_from_fe on real CalculiX orthotropic solves (centre-cracked plate, a / W = 0.05)',
  () => {
    it.each([
      ['plane stress, E_x 60 GPa, E_y 20 GPa, axes along the crack', 'plane_stress', SOFT_ACROSS, 0],
      ['plane stress, E_x 20 GPa, E_y 60 GPa, axes along the crack', 'plane_stress', STIFF_ACROSS, 0],
      ['plane strain, E_x 60 GPa, E_y 20 GPa, axes along the crack', 'plane_strain', SOFT_ACROSS, 0],
      ['plane stress, axes rotated 30 degrees (K_II stays 0)', 'plane_stress', SOFT_ACROSS, 30],
      ['plane strain, axes rotated -60 degrees (K_II stays 0)', 'plane_strain', STIFF_ACROSS, -60],
    ] as const)(
      '%s: K_I = sigma sqrt(pi a), K_II = 0 at both tips, independent of the orthotropy',
      async (name, state, constants, angle) => {
        const solved = await solve(state, constants, angle);
        const right = kOf(solved.orthotropic, solved.analysisId, HALF_CRACK);
        const left = kOf(solved.orthotropic, solved.analysisId, -HALF_CRACK);
        console.warn(
          `${name}: K_I(a) = ${right.KI.toFixed(2)} (${((right.KI / K_REFERENCE - 1) * 100).toFixed(2)} %), K_II ${(right.KII / K_REFERENCE).toExponential(2)}, spread ${right.spread.toFixed(2)} %; ` +
            `K_I(-a) = ${left.KI.toFixed(2)} (${((left.KI / K_REFERENCE - 1) * 100).toFixed(2)} %), K_II ${(left.KII / K_REFERENCE).toExponential(2)}; ` +
            `reference ${K_REFERENCE.toFixed(2)}`,
        );
        for (const tip of [right, left]) {
          expect(Math.abs(tip.KI / K_REFERENCE - 1)).toBeLessThan(0.005);
          expect(Math.abs(tip.KII / K_REFERENCE)).toBeLessThan(0.002);
        }
      },
      180_000,
    );

    it('CalculiX CPE4 under a uniform dT with an orthotropic stiffness and CTE expands in plane by alpha_i dT + k_i alpha_3 dT, k_i = -a_i3 / a33 = [nu13 E3 / E1, nu23 E3 / E2]: the eigenstrain the integral subtracts', async () => {
      const jobDirectory = mkdtempSync(path.join(directory, 'thermal-'));
      const c = SOFT_ACROSS;
      const alphas = [8e-6, 16e-6, 30e-6] as const;
      const deck = [
        '*NODE\n1,0,0,0\n2,1,0,0\n3,1,1,0\n4,0,1,0',
        '*ELEMENT, TYPE=CPE4, ELSET=E\n1,1,2,3,4',
        `*MATERIAL, NAME=M\n*ELASTIC,TYPE=ENGINEERING CONSTANTS\n${[c.E1, c.E2, c.E3, c.nu12, c.nu13, c.nu23, c.G12, c.G13].join(',')}\n${c.G23}\n*EXPANSION, TYPE=ORTHO, ZERO=20\n${alphas.join(',')}`,
        '*SOLID SECTION, ELSET=E, MATERIAL=M\n1.',
        '*INITIAL CONDITIONS, TYPE=TEMPERATURE\n1,20\n2,20\n3,20\n4,20',
        '*BOUNDARY\n1,1,2\n2,2,2\n4,1,1',
        '*STEP\n*STATIC\n*TEMPERATURE\n1,120\n2,120\n3,120\n4,120\n*NODE FILE\nU\n*END STEP',
      ].join('\n');
      writeFileSync(path.join(jobDirectory, 'job.inp'), `${deck}\n`);
      const ran = await createCcxRunner({ ...FEA_TOOL_ENV }).run(jobDirectory, 'job', 60_000);
      expect(ran.exitCode, ran.log).toBe(0);
      const steps = parseFrd(readFileSync(path.join(jobDirectory, 'job.frd'), 'utf8'));
      const [k1, k2] = outOfPlaneCoupling(c);
      expect(steps[0]?.fields['DISP']?.values['2']?.[0]).toBeCloseTo((alphas[0] + k1 * alphas[2]) * 100, 9);
      expect(steps[0]?.fields['DISP']?.values['4']?.[1]).toBeCloseTo((alphas[1] + k2 * alphas[2]) * 100, 9);
    });
  },
);
