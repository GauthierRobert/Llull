/**
 * PRC-b: FE springback of the same plane-strain strip as feaSpringback.test.ts (end rotation to a mid-surface radius of 60 mm, release, real CalculiX 2.21) with LINEAR ISOTROPIC
 * HARDENING (j2_plasticity isotropic linear, modulusKind plastic with H = E E_t/(E - E_t), written as a *PLASTIC table), against the hardening closed form of TECHNICAL_SPEC §13.7,
 * R_i/R_f = (1 - r)(4u^3 - 3u + 1) with the plane-strain E, Y and E_t of springback.ts. VC-PRC-11: 5 % on R_f. Material values are test inputs, not a material claim. Skipped without ccx.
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
import { meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';

/** Test inputs (an aluminium-like sheet; E, nu and the yield are NOT claims about an alloy). */
const E_GPA = 70;
const NU = 0.33;
const YIELD_MPA = 300;
/** E_t = 2 GPa (2.9 % of E). A 3.5 GPa run did not converge in the release step (NLS_NOT_CONVERGED, TECHNICAL_SPEC §13.7). */
const TANGENT_MPA = 2000;
/** The CalculiX card writer refuses modulusKind tangent (it resolves the hardening without E): the same law is given as the plastic modulus H = E E_t/(E - E_t). */
const PLASTIC_MODULUS_MPA = (E_GPA * 1000 * TANGENT_MPA) / (E_GPA * 1000 - TANGENT_MPA);
const SOURCE = { citation: 'test input of the VC-PRC-11 hardening case (not a material claim)' };
const THICKNESS = 2;
const LENGTH = 40;
/** Radius of curvature of the mid-surface the end rotation asks for (mm). */
const RHO = 60;
const CELL = 1;
const LAYERS = 4;
const INCREMENTS = { initialIncrement: 0.02, minIncrement: 1e-6, maxIncrement: 0.05, maxIncrements: 2000 };

interface Strip {
  readonly nodes: FeMeshArtifact['nodes'];
  readonly elements: number[][];
  readonly left: readonly number[];
  readonly right: readonly number[];
}

/** CPE8 mesh of [0, LENGTH] x [-THICKNESS/2, THICKNESS/2], cells of CELL x THICKNESS / LAYERS (z = 0 for every node, the plane-strain convention). */
function stripMesh(): Strip {
  const columns = Math.round(LENGTH / CELL);
  const xs = Array.from({ length: 2 * columns + 1 }, (_, i) => (i * CELL) / 2);
  const ys = Array.from({ length: 2 * LAYERS + 1 }, (_, j) => -THICKNESS / 2 + (j * THICKNESS) / (2 * LAYERS));
  const ids = new Map<string, number>();
  const nodes: [number, number, number, number][] = [];
  const node = (i: number, j: number): number => {
    const key = `${i},${j}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      ids.set(key, id);
      nodes.push([id, xs[i] ?? 0, ys[j] ?? 0, 0]);
    }
    return id;
  };
  const elements: number[][] = [];
  for (let cj = 0; cj < LAYERS; cj += 1)
    for (let ci = 0; ci < columns; ci += 1) {
      const at = (di: number, dj: number): number => node(2 * ci + di, 2 * cj + dj);
      elements.push([elements.length + 1, at(0, 0), at(2, 0), at(2, 2), at(0, 2), at(1, 0), at(2, 1), at(1, 2), at(0, 1)]);
    }
  const column = (i: number): number[] => ys.map((_, j) => node(i, j));
  return { nodes, elements, left: column(0), right: column(xs.length - 1) };
}

/** Pivot P of the rigid rotation by `angle` (ccw about +z) that takes the end-face centre (LENGTH, 0) onto the arc of radius `rho` at arc length LENGTH (centre of curvature (0, rho)). */
function pivot(rho: number, angle: number): [number, number] {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const [bx, by] = [rho * Math.sin(angle), rho * (1 - Math.cos(angle))];
  const [rx, ry] = [c * LENGTH, s * LENGTH];
  const [dx, dy] = [bx - rx, by - ry];
  // (I - R) P = d, with I - R = [[1 - c, s], [-s, 1 - c]]
  const det = (1 - c) * (1 - c) + s * s;
  return [((1 - c) * dx - s * dy) / det, (s * dx + (1 - c) * dy) / det];
}

let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-springback-ccx-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

function run(doc: CadDocument, name: string, params: Record<string, unknown>): { doc: CadDocument; affected: string[] } {
  const result = execute(doc, name, params, ctx());
  expect(result.rejected, result.summary).not.toBe(true);
  return { doc: result.document, affected: result.affected };
}

interface Solved {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly formStep: string;
  readonly releaseStep: string;
}

/** The strip bent to RHO in `rotations` equal rotation steps (same pivot, increasing total angle), then released; solved with the real ccx. */
async function solveBend(rotations: number): Promise<Solved> {
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const done = run(current, name, params);
    current = done.doc;
    return done.affected;
  };
  step('set_units', { units: 'mm' });
  const boxId = step('add_box', { size: [LENGTH, THICKNESS, 1], position: [0, -THICKNESS / 2, 0], anchor: 'min' })[0] ?? '';
  step('create_material', { name: 'sheet', density: 0.0027, color: '#c0c0c0', metalness: 1, roughness: 0.4 });
  const validity = [{ variable: 'T', unit: 'K', data: [293, 293] }];
  step('add_material_model', {
    material: 'sheet',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: E_GPA, unit: 'GPa' }, nu: { value: NU, unit: '1' } },
    basis: 'company',
    source: SOURCE,
    validity,
  });
  step('add_material_model', {
    material: 'sheet',
    id: 'j2',
    model: {
      kind: 'j2_plasticity',
      isotropic: {
        kind: 'linear',
        yieldStress: { value: YIELD_MPA, unit: 'MPa' },
        modulus: { value: PLASTIC_MODULUS_MPA, unit: 'MPa' },
        modulusKind: 'plastic',
      },
      kinematic: { kind: 'none' },
    },
    basis: 'company',
    source: SOURCE,
    validity: [...validity, { variable: 'equivalentPlasticStrain', unit: '1', data: [0, 0.2] }],
  });
  step('define_constitutive_set', { material: 'sheet', set: { id: 'ep', elastic: 'elastic', plastic: 'j2' }, makeDefault: true });
  step('assign_material', { materialName: 'sheet', entityIds: [boxId] });
  const analysisId =
    step('create_analysis', { name: 'bend', analysisType: 'nonlinear_static', unitSystem: 'N-mm-t-s', solver: 'calculix' })[0] ?? '';
  step('set_part_idealization', {
    analysisId,
    entityId: boxId,
    idealization: 'plane_strain',
    thickness: 1,
    sourceFacesNear: [[LENGTH / 2, 0, 0]],
  });
  step('set_part_constitutive_set', { analysisId, entityId: boxId, constitutiveSetId: 'ep' });
  const clamp =
    step('add_fea_constraint', { analysisId, name: 'clamp', kind: 'fixed', target: { entityId: boxId, facesNear: [[0, 0, 0.5]] } })[0] ??
    '';
  step('set_nonlinear_controls', { analysisId, nlgeom: true, outputIncrements: 'all' });
  const rotationSteps: string[] = [];
  // step k bends the strip to curvature k / (n RHO) with the arc length of the mid-surface kept (the end face centre stays on the arc): a straight ramp of the end face
  // between two such states is a short chord, so the strip is never compressed axially (one ramp of the whole bend shortens it by 2 % and the slender strip buckles)
  for (let k = 1; k <= rotations; k += 1) {
    const radius = (RHO * rotations) / k;
    const angle = LENGTH / radius;
    const [px, py] = pivot(radius, angle);
    rotationSteps.push(
      step('add_analysis_step', {
        analysisId,
        name: `bend ${k}/${rotations}`,
        multipliers: {},
        control: {
          kind: 'rotation',
          target: { entityId: boxId, facesNear: [[LENGTH, 0, 0.5]] },
          axisPoint: [px, py, 0],
          axis: [0, 0, 1],
          angleDeg: (angle * 180) / Math.PI,
          ...INCREMENTS,
        },
      })[0] ?? '',
    );
  }
  const releaseStep =
    step('add_analysis_step', { analysisId, name: 'release', multipliers: {}, control: { kind: 'load', ...INCREMENTS } })[0] ?? '';
  const grid = stripMesh();
  const nodeSets: Record<string, number[]> = { [`C_${clamp}`]: [...grid.left] };
  for (const id of rotationSteps) nodeSets[`S_${id}`] = [...grid.right];
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: grid.nodes,
    blocks: [{ type: 'CPE8', entityId: boxId, elements: grid.elements }],
    nodeSets,
    faceSets: {},
    targets: {},
  };
  step('record_fe_mesh', { analysisId, summary: meshSummary(mesh, store.put(mesh)) });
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
  return { doc, analysisId, formStep: rotationSteps.at(-1) ?? '', releaseStep };
}

interface FitData {
  readonly radius: number;
  readonly angleDeg: number;
  readonly residualRelative: number;
}

interface ReportData {
  readonly formed: FitData;
  readonly released: FitData;
  readonly springbackDeg: number;
  readonly items: readonly unknown[];
  readonly closedForm: {
    readonly releasedRadius: number;
    readonly releasedAngleDeg: number;
    readonly u: number;
    readonly closedFormRatio: number;
    readonly radiusDifference: number;
  };
}

const report = (solved: Solved, tolerance = 1e-6): ReportData => {
  const result = execute(
    solved.doc,
    'fe_springback_report',
    {
      analysisId: solved.analysisId,
      formStep: solved.formStep,
      releaseStep: solved.releaseStep,
      fibre: { from: [0, 0, 0], to: [LENGTH, 0, 0], tolerance },
      closedForm: {
        thickness_mm: THICKNESS,
        E: { value: E_GPA, unit: 'GPa', source: SOURCE.citation },
        yield: { value: YIELD_MPA, unit: 'MPa', source: SOURCE.citation },
        tangentModulus: { value: TANGENT_MPA, unit: 'MPa', source: SOURCE.citation },
        nu: { value: NU, source: SOURCE.citation },
        stressState: 'plane_strain',
      },
    },
    ctx(),
  );
  expect(result.rejected, result.summary).not.toBe(true);
  return result.data as unknown as ReportData;
};

describe.skipIf(requireTools([['calculix', HAS_CCX]]))(
  'FE springback of a plane-strain strip with linear hardening (real CalculiX)',
  () => {
    it.each([4])(
      'bends to R = %i-step rotation, releases, and the released radius is within 5 % of the hardening closed form (VC-PRC-11)',
      async (rotations) => {
        const solved = await solveBend(rotations);
        const data = report(solved);
        const { formed, released, closedForm } = data;
        console.warn(
          `FE hardening springback (E_t ${TANGENT_MPA} MPa), ${rotations} rotation step(s): formed R ${formed.radius.toFixed(3)} mm (${formed.angleDeg.toFixed(3)} deg, circle residual ${(formed.residualRelative * 100).toFixed(3)} %), ` +
            `released R ${released.radius.toFixed(3)} mm (${released.angleDeg.toFixed(3)} deg), springback ${data.springbackDeg.toFixed(3)} deg, R_i/R_f FE ${(formed.radius / released.radius).toFixed(4)}; ` +
            `closed form R_f ${closedForm.releasedRadius.toFixed(3)} mm / ${closedForm.releasedAngleDeg.toFixed(3)} deg (u ${closedForm.u}, R_i/R_f ${closedForm.closedFormRatio}), FE R_f / closed form - 1 = ${(closedForm.radiusDifference * 100).toFixed(2)} %`,
        );
        expect(data.items).toEqual([]);
        expect(released.radius).toBeGreaterThan(1.3 * formed.radius);
        expect(Math.abs(closedForm.releasedAngleDeg / released.angleDeg - 1)).toBeLessThan(0.05);
        expect(Math.abs(formed.radius / RHO - 1)).toBeLessThan(0.02);
        expect(Math.abs(closedForm.radiusDifference)).toBeLessThan(0.05);
        // hardening matters: the elastic-perfectly plastic closed form (R_i/R_f = 4u^3 - 3u + 1 at the same u) is more than 2 % off the FE radius
        const u = closedForm.u;
        const perfect = formed.radius / (4 * u * u * u - 3 * u + 1);
        expect(released.radius / perfect - 1).toBeGreaterThan(0.02);
      },
      300_000,
    );
  },
);
