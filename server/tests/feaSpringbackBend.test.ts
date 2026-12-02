/**
 * PHY-16 PRC-b: FE springback of a 3-point air bend through the real CalculiX 2.21 (no mesher, hand-built C3D10 tets). Half model (symmetry plane x = 0) of a 2 mm strip of an
 * elastic-perfectly plastic metal on a rounded die, formed by a rounded punch driven by a displacement control (strip <-> punch and strip <-> die are contact pairs), then
 * released: the release step removes both pairs (`*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE` from the pairs' activeSteps) and, being a load step, drops the punch drive (the
 * deck restates the constraints, the punch returns to its fixed top). The strip is supported by the symmetry plane (ux), the slab faces (uz, plane strain), the die contact and a pinned mid-plane
 * line over the die apex (uy): that pin acts during the stroke too, so the forming support is pin + die (over-constrained there); in the release it is the only uy hold (3-2-1). fe_springback_report fits circles to the mid-surface fibre at the punch contact zone at the end of both steps. The closed form is
 * the pure-bending moment-curvature one of springback.ts; a 3-point bend is NOT pure bending. Measured at the 8 mm stroke only, cause of the gap not isolated, no mesh convergence
 * (see TECHNICAL_SPEC 13.5.1). The tolerances asserted below are regression pins of this configuration, not VC-PRC-11 limits.
 * Material values are test inputs, not a material claim. Skipped without ccx.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { writeInp } from '@cae/decks/inpWriter';
import { caseOf } from '@cae/shared/access';
import { trustedRecord } from '@cae/shared/trust';
import { stepOfLoadCase } from '@cae/results/fields';
import { meshSummary } from '@cae/results/summary';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { requireTools } from '../../tests/requireTool';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';
import { TetMesh } from './tetBlockMesh';

/** Test inputs (an aluminium-like sheet and a stiffer tool; NOT claims about an alloy). */
const SOURCE = { citation: 'test input of the PRC-b air-bend case (not a material claim)' };
const E_GPA = 70;
const NU = 0.33;
const YIELD_MPA = 300;
const TOOL_E_GPA = 210;
const T = 2;
const HALF_LENGTH = 40;
const HALF_SPAN = 30;
const PUNCH_RADIUS = 31;
const PUNCH_HALF_WIDTH = 14;
const DIE_RADIUS = 6;
const DIE_HALF_WIDTH = 4;
/** Punch stroke (mm). Strokes 5 and 12 were run once by hand (see TECHNICAL_SPEC 13.5.1), they are not in the suite. */
const STROKE = 8;
/** Penalty slope (MPa/mm): 1e7 did not converge in CalculiX (code 201 after 18 increments); 3e6 and 1e6 converge with the same formed state. */
const SLOPE = 1e6;
const INCREMENTS = { initialIncrement: 0.02, minIncrement: 1e-6, maxIncrement: 0.05, maxIncrements: 2000 };

/** Prints a measured row (and appends it to the file named by LLULL_BEND_SWEEP_OUT, for a run whose console is not shown). */
function log(line: string): void {
  console.warn(line);
  const out = process.env['LLULL_BEND_SWEEP_OUT'];
  if (out !== undefined) appendFileSync(out, `${line}\n`);
}

/** Offset of the circle of radius r below its apex at horizontal distance x: r - sqrt(r^2 - x^2). */
const sag = (r: number, x: number): number => r - Math.sqrt(r * r - x * x);

let directory = '';
let store: FeArtifactStore;
beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-springback-bend-'));
  store = createFeArtifactStore(directory);
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const ctx = (): ReturnType<typeof defaultContext> => ({ ...defaultContext(), feaArtifacts: store });

interface Solved {
  readonly doc: CadDocument;
  readonly analysisId: string;
  readonly formStep: string;
  readonly releaseStep: string;
  readonly pairs: readonly string[];
}

/** Builds the case, the mesh and solves it with the real ccx. */
const solvedBends = new Map<string, Promise<Solved>>();

interface BendOptions {
  /** Keep both tool pairs active in the release step (control run). */
  readonly keepPairs?: boolean;
  /** Punch stroke (mm). */
  readonly stroke?: number;
  /** Coulomb coefficient of both tool pairs (a TEST value of the sweep, not a material default); absent = frictionless. */
  readonly friction?: number;
}

/** One solve per configuration for the whole file (each is a ~100 s CalculiX run). */
function solveBendOnce(options: BendOptions = {}): Promise<Solved> {
  const key = `${options.keepPairs === true}|${options.stroke ?? STROKE}|${options.friction ?? 0}`;
  const known = solvedBends.get(key);
  if (known !== undefined) return known;
  const started = solveBend(options);
  solvedBends.set(key, started);
  return started;
}

async function solveBend(options: BendOptions): Promise<Solved> {
  const { keepPairs = false, stroke = STROKE, friction } = options;
  const frictionParams = friction === undefined ? {} : { friction: { mu: friction } };
  let current = createEmptyDocument();
  const step = (name: string, params: Record<string, unknown>): string[] => {
    const result = execute(current, name, params, ctx());
    expect(result.rejected, result.summary).not.toBe(true);
    current = result.document;
    return result.affected;
  };
  const first = (name: string, params: Record<string, unknown>): string => step(name, params)[0] ?? '';
  step('set_units', { units: 'mm' });
  const strip = first('add_box', { size: [HALF_LENGTH, T, 1], position: [0, -T / 2, 0], anchor: 'min' });
  const punch = first('add_box', { size: [PUNCH_HALF_WIDTH, 8, 1], position: [0, T / 2, 0], anchor: 'min' });
  const die = first('add_box', { size: [2 * DIE_HALF_WIDTH, 8, 1], position: [HALF_SPAN - DIE_HALF_WIDTH, -T / 2 - 8, 0], anchor: 'min' });
  const validity = [{ variable: 'T', unit: 'K', data: [293, 293] }];
  const model = (material: string, id: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}): void => {
    step('add_material_model', { material, id, model: body, basis: 'company', source: SOURCE, validity, ...extra });
  };
  step('create_material', { name: 'sheet', density: 0.0027, color: '#c0c0c0', metalness: 1, roughness: 0.4 });
  model('sheet', 'elastic', { kind: 'elastic_isotropic', E: { value: E_GPA, unit: 'GPa' }, nu: { value: NU, unit: '1' } });
  model(
    'sheet',
    'j2',
    { kind: 'j2_plasticity', isotropic: { kind: 'perfect', yieldStress: { value: YIELD_MPA, unit: 'MPa' } }, kinematic: { kind: 'none' } },
    { validity: [...validity, { variable: 'equivalentPlasticStrain', unit: '1', data: [0, 0.2] }] },
  );
  step('define_constitutive_set', { material: 'sheet', set: { id: 'ep', elastic: 'elastic', plastic: 'j2' }, makeDefault: true });
  step('create_material', { name: 'tool', density: 0.0078, color: '#606060', metalness: 1, roughness: 0.4 });
  model('tool', 'elastic', { kind: 'elastic_isotropic', E: { value: TOOL_E_GPA, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } });
  step('define_constitutive_set', { material: 'tool', set: { id: 'el', elastic: 'elastic' }, makeDefault: true });
  step('assign_material', { materialName: 'sheet', entityIds: [strip] });
  step('assign_material', { materialName: 'tool', entityIds: [punch, die] });
  const analysisId = first('create_analysis', {
    name: 'air bend',
    analysisType: 'nonlinear_static',
    unitSystem: 'N-mm-t-s',
    solver: 'calculix',
  });
  for (const entityId of [strip, punch, die]) step('set_part_idealization', { analysisId, entityId, idealization: 'solid' });
  step('set_part_constitutive_set', { analysisId, entityId: strip, constitutiveSetId: 'ep' });
  const constraint = (name: string, kind: string, entityId: string, near: Vec3[], dofs?: Record<string, number>): string =>
    first('add_fea_constraint', { analysisId, name, kind, ...(dofs === undefined ? {} : { dofs }), target: { entityId, facesNear: near } });
  const symmetry = constraint('symmetry plane', 'displacement', strip, [[0, 0, 0.5]], { ux: 0 });
  const slab = [strip, punch, die].map((entityId) => constraint('plane strain slab', 'displacement', entityId, [[5, 0, 0]], { uz: 0 }));
  const pin = constraint('3-2-1 hold over the die apex', 'displacement', strip, [[HALF_SPAN, 0, 0]], { uy: 0 });
  const punchTop = constraint('punch top', 'fixed', punch, [[5, T / 2 + 8, 0.5]]);
  const dieBottom = constraint('die bottom', 'fixed', die, [[HALF_SPAN, -T / 2 - 8, 0.5]]);
  step('set_nonlinear_controls', { analysisId, nlgeom: true, outputIncrements: 'all' });
  const formStep = first('add_analysis_step', {
    analysisId,
    name: 'punch stroke',
    multipliers: {},
    control: {
      kind: 'displacement',
      target: { entityId: punch, facesNear: [[5, T / 2 + 8, 0.5]] },
      dof: 'uy',
      value: -stroke,
      ...INCREMENTS,
    },
  });
  const releaseStep = first('add_analysis_step', {
    analysisId,
    name: 'tools removed',
    multipliers: {},
    control: { kind: 'load', ...INCREMENTS },
  });
  const pairs = [
    step('add_contact_pair', {
      analysisId,
      name: 'strip-punch',
      formulation: 'surface_to_surface',
      behaviour: { kind: 'linear', slope: SLOPE },
      slave: { entityId: strip, facesNear: [[2, T / 2, 0.5]] },
      master: { entityId: punch, facesNear: [[2, T / 2, 0.5]] },
      ...frictionParams,
      ...(keepPairs ? {} : { activeSteps: [formStep] }),
    })[1] ?? '',
    step('add_contact_pair', {
      analysisId,
      name: 'strip-die',
      behaviour: { kind: 'linear', slope: SLOPE },
      slave: { entityId: strip, facesNear: [[HALF_SPAN, -T / 2, 0.5]] },
      master: { entityId: die, facesNear: [[HALF_SPAN, -T / 2, 0.5]] },
      ...frictionParams,
      ...(keepPairs ? {} : { activeSteps: [formStep] }),
    })[1] ?? '',
  ];

  const mesh = new TetMesh();
  const stripBlock = mesh.addBlock([40, 4, 1], [0, -T / 2, 0], [HALF_LENGTH, T, 1]);
  const punchBlock = mesh.addBlock([14, 4, 1], [0, T / 2, 0], [PUNCH_HALF_WIDTH, 8, 1], ([x, y, z]) => [
    x,
    y + sag(PUNCH_RADIUS, x) * (1 - (y - T / 2) / 8),
    z,
  ]);
  const dieBlock = mesh.addBlock([8, 4, 1], [HALF_SPAN - DIE_HALF_WIDTH, -T / 2 - 8, 0], [2 * DIE_HALF_WIDTH, 8, 1], ([x, y, z]) => [
    x,
    y - sag(DIE_RADIUS, x - HALF_SPAN) * ((y + T / 2 + 8) / 8),
    z,
  ]);
  const all = (block: typeof stripBlock): number[] => block.nodesWhere(() => true);
  const [ny, midX] = [4, 2 * HALF_SPAN];
  const nodeSets: Record<string, number[]> = {
    [`C_${symmetry}`]: stripBlock.nodesWhere(([i]) => i === 0),
    [`C_${slab[0]}`]: all(stripBlock),
    [`C_${slab[1]}`]: all(punchBlock),
    [`C_${slab[2]}`]: all(dieBlock),
    [`C_${pin}`]: stripBlock.nodesWhere(([i, j]) => i === midX && j === ny),
    [`C_${punchTop}`]: punchBlock.nodesWhere(([, j]) => j === 2 * 4),
    [`C_${dieBottom}`]: dieBlock.nodesWhere(([, j]) => j === 0),
    [`S_${formStep}`]: punchBlock.nodesWhere(([, j]) => j === 2 * 4),
  };
  const faceSets: Record<string, [number, number][]> = {
    [`CP_${pairs[0]}_S`]: stripBlock.facesWhere(([i, j]) => j === 2 * 4 && i <= 2 * PUNCH_HALF_WIDTH),
    [`CP_${pairs[0]}_M`]: punchBlock.facesWhere(([, j]) => j === 0),
    [`CP_${pairs[1]}_S`]: stripBlock.facesWhere(([i, j]) => j === 0 && i >= 2 * (HALF_SPAN - DIE_HALF_WIDTH - 4)),
    [`CP_${pairs[1]}_M`]: dieBlock.facesWhere(([, j]) => j === 2 * 4),
  };
  const artifact: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(current, analysisId, 'mesh'),
    nodes: mesh.nodes,
    blocks: [
      { type: 'C3D10', entityId: strip, elements: stripBlock.elements },
      { type: 'C3D10', entityId: punch, elements: punchBlock.elements },
      { type: 'C3D10', entityId: die, elements: dieBlock.elements },
    ],
    nodeSets,
    faceSets,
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
  return { doc, analysisId, formStep, releaseStep, pairs };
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
  readonly toolContact: { readonly removed: readonly unknown[]; readonly kept: readonly unknown[] };
  readonly closedForm: {
    readonly releasedRadius: number;
    readonly releasedAngleDeg: number;
    readonly closedFormRatio: number;
    readonly radiusDifference: number;
  };
}

interface AirBendData {
  readonly regime: string;
  readonly loadedRadius: number;
  readonly releasedRadius: number | null;
  readonly radiusDifference: number | null;
  readonly plasticMomentFraction: number;
  readonly tightestRadius?: number;
}

const closedForm = {
  thickness_mm: T,
  E: { value: E_GPA, unit: 'GPa', source: SOURCE.citation },
  yield: { value: YIELD_MPA, unit: 'MPa', source: SOURCE.citation },
  nu: { value: NU, source: SOURCE.citation },
  stressState: 'plane_strain',
};

const ask = (solved: Solved, from: number, to: number, airBend?: Record<string, number>): ReturnType<typeof execute> =>
  execute(
    solved.doc,
    'fe_springback_report',
    {
      analysisId: solved.analysisId,
      formStep: solved.formStep,
      releaseStep: solved.releaseStep,
      planeNormal: [0, 0, 1],
      fibre: { from: [from, 0, 0], to: [to, 0, 0], tolerance: 1e-6 },
      closedForm: airBend === undefined ? closedForm : { ...closedForm, airBend },
    },
    ctx(),
  );

const report = (solved: Solved, reach: number): ReportData => {
  const result = ask(solved, 0, reach);
  expect(result.rejected, result.summary).not.toBe(true);
  return result.data as unknown as ReportData;
};

/** The air-bend closed form of the fibre [from, to] (punch line at x = 0, support at x = HALF_SPAN), or the refusal code. */
function airBendOf(solved: Solved, from: number, to: number): { readonly fe: ReportData; readonly air: AirBendData } {
  const result = ask(solved, from, to, { punchToSupport_mm: HALF_SPAN, fibreStartFromPunch_mm: from });
  expect(result.rejected, result.summary).not.toBe(true);
  const data = result.data as unknown as ReportData & { closedFormAirBend: AirBendData };
  return { fe: data, air: data.closedFormAirBend };
}

/** uy of the strip centre node (0, 0, 0) at the end of solver step `step` (1 form, 2 release), straight from the stored results. */
function centreUy(solved: Solved, step: number): number {
  const analysis = caseOf(solved.doc, solved.analysisId);
  if (analysis === undefined) throw new Error('no case');
  const trust = trustedRecord(solved.doc, analysis, store);
  const node = trust.meshArtifact?.nodes.find((entry) => entry[1] === 0 && entry[2] === 0 && entry[3] === 0)?.[0];
  const values = trust.resultsArtifact === null ? undefined : stepOfLoadCase(trust.resultsArtifact, step - 1)?.fields['DISP']?.values;
  const uy = node === undefined ? undefined : values?.[String(node)]?.[1];
  if (uy === undefined) throw new Error('no centre displacement');
  return uy;
}

describe.skipIf(requireTools([['calculix', HAS_CCX]]))('FE springback of a 3-point air bend (real CalculiX, contact)', () => {
  it('forms with a punch stroke, releases it by removing the tool contact, and pins the measured gap to the pure-bending closed form (regression pins, not VC limits)', async () => {
    const solved = await solveBendOnce();
    const rows = [2, 3, 6, 12].map((reach) => ({ reach, data: report(solved, reach) }));
    for (const { reach, data } of rows) {
      const { formed, released, closedForm } = data;
      console.warn(
        `air bend fibre [0, ${reach}] mm: formed R ${formed.radius.toFixed(2)} mm (${formed.angleDeg.toFixed(3)} deg, residual ${(formed.residualRelative * 100).toFixed(3)} %), released R ${released.radius.toFixed(2)} mm ` +
          `(${released.angleDeg.toFixed(3)} deg), R_i/R_f FE ${(formed.radius / released.radius).toFixed(4)} vs closed form ${closedForm.closedFormRatio.toFixed(4)}; ` +
          `FE R_f / closed form - 1 = ${(closedForm.radiusDifference * 100).toFixed(2)} %`,
      );
    }
    const hinge = rows.find((row) => row.reach === 3)?.data;
    const wide = rows.find((row) => row.reach === 12)?.data;
    if (hinge === undefined || wide === undefined) throw new Error('no rows');
    expect(rows.every((row) => row.data.items.length === 0)).toBe(true);
    expect(rows.every((row) => row.data.toolContact.removed.length === 2 && row.data.toolContact.kept.length === 0)).toBe(true);
    // the strip sprang back: larger radius, smaller angle, and no circle residual above 0.1 %
    expect(hinge.released.radius).toBeGreaterThan(1.05 * hinge.formed.radius);
    expect(hinge.springbackDeg).toBeGreaterThan(0.5);
    expect(rows.every((row) => row.data.formed.residualRelative < 1e-3 && row.data.released.residualRelative < 1e-3)).toBe(true);
    // measured (ccx 2.21, stroke 8 mm only): -3.7 % at the 3 mm fibre, -8.2 % over 12 mm; regression pins of this configuration, the cause is not isolated
    expect(Math.abs(hinge.closedForm.radiusDifference)).toBeLessThan(0.04);
    expect(Math.abs(wide.closedForm.radiusDifference)).toBeLessThan(0.09);
    // the elastic-perfectly plastic air-bend closed form cannot place the hinge curvature of these fibres (formed R 17.9 / 50.6 mm against a tightest ~80 / ~160 mm): regime unreachable, no number
    for (const reach of [3, 12]) {
      const { air, fe } = airBendOf(solved, 0, reach);
      expect(air.regime).toBe('unreachable');
      expect(air.releasedRadius).toBeNull();
      expect(air.tightestRadius ?? 0).toBeGreaterThan(fe.formed.radius);
    }
  }, 900_000);

  it.skipIf(process.env['LLULL_BEND_SWEEP'] === undefined)(
    'sweep (opt-in, LLULL_BEND_SWEEP=1): stroke 5 / 8 / 12 and friction 0.1 against the local and the air-bend closed forms',
    async () => {
      const fibres: [number, number][] = [
        [0, 2],
        [0, 3],
        [0, 6],
        [0, 12],
        [3, 9],
        [4, 12],
        [6, 14],
      ];
      const configurations: BendOptions[] = [{ stroke: 5 }, { stroke: 8 }, { stroke: 12 }, { stroke: 8, friction: 0.1 }];
      const gaps = new Map<string, number>();
      for (const configuration of configurations) {
        const solved = await solveBendOnce(configuration);
        for (const [from, to] of fibres) {
          const { fe, air } = airBendOf(solved, from, to);
          const label = `stroke ${configuration.stroke} mu ${configuration.friction ?? 0} fibre [${from}, ${to}]`;
          gaps.set(label, fe.closedForm.radiusDifference);
          log(
            `air bend sweep ${label}: formed R ${fe.formed.radius.toFixed(2)} released R ${fe.released.radius.toFixed(2)}; local gap ${(fe.closedForm.radiusDifference * 100).toFixed(2)} %; ` +
              (air.regime === 'plastic'
                ? `air-bend plastic R_f ${air.releasedRadius?.toFixed(2)} gap ${((air.radiusDifference ?? Number.NaN) * 100).toFixed(2)} % (M0/Mp ${air.plasticMomentFraction})`
                : `air-bend ${air.regime}${air.tightestRadius === undefined ? '' : ` (tightest ${air.tightestRadius} mm)`}`),
          );
        }
      }
      const gap = (label: string): number => gaps.get(label) ?? Number.NaN;
      // loose, signed: the 8 mm stroke undershoots the local form (negative), the 5 mm hinge fibres overshoot (positive), friction (mu 0.1) shrinks the 8 mm gap
      expect(gap('stroke 8 mu 0 fibre [0, 12]')).toBeLessThan(-0.03);
      expect(gap('stroke 5 mu 0 fibre [0, 3]')).toBeGreaterThan(0);
      for (const fibre of ['[0, 3]', '[0, 6]', '[0, 12]'])
        expect(Math.abs(gap(`stroke 8 mu 0.1 fibre ${fibre}`))).toBeLessThan(Math.abs(gap(`stroke 8 mu 0 fibre ${fibre}`)));
    },
    3_600_000,
  );

  it('control run: the removed pairs are written as *MODEL CHANGE REMOVE, and keeping them changes nothing because the released strip is clear of the tools', async () => {
    const [removed, kept] = [await solveBendOnce(), await solveBendOnce({ keepPairs: true })];
    const deckOf = (solved: Solved): string => {
      const analysis = caseOf(solved.doc, solved.analysisId);
      const mesh = analysis === undefined ? null : trustedRecord(solved.doc, analysis, store).meshArtifact;
      const written = mesh === null ? null : writeInp(solved.doc, solved.analysisId, mesh);
      if (written === null || !('text' in written)) throw new Error('no deck');
      return written.text;
    };
    expect(deckOf(removed).split('*STEP')[2]).toContain('*MODEL CHANGE, TYPE=CONTACT PAIR, REMOVE\nCPS_1, CPM_1\nCPS_2, CPM_2\n');
    expect(deckOf(kept)).not.toContain('*MODEL CHANGE');
    const [freed, held] = [centreUy(removed, 2), centreUy(kept, 2)];
    console.warn(
      `air bend centre uy after release: pairs removed ${freed.toFixed(4)} mm, pairs kept ${held.toFixed(4)} mm (formed ${centreUy(removed, 1).toFixed(4)} mm)`,
    );
    // observed: identical to the printed precision (the contact opens by itself once the punch drive is gone and the pin holds the strip): REMOVE guarantees the free state, it does not change it here
    expect(Math.abs(freed - held)).toBeLessThan(1e-3);
  }, 900_000);
});
