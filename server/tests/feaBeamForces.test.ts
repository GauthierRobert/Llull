/**
 * Beam section forces and moments (`fea_beam_forces`, 05 §13.x) on CalculiX 2.21 against statics. Box 500 x 20 x 40 mm (section 1-axis = the 40 mm side z, 2-axis = -y), clamped
 * at x = 0, 16 elements; the closed forms are the equilibrium values: tip force P: V = P, M = P (L - x); axial force F: N = F; tip torque T: T; tip moment: M constant;
 * an L-frame (column 400, arm 300, 20 x 20 mm, vertical tip load): column N = -P, M = P B, arm V = P, M = P (B - x), and the moment / force balance of the joint in global axes.
 * Tolerances (measured, see §13.x): 1e-5 of the largest value on every element of a uniform member (measured 1e-7 to 1.4e-6, the tip elements included); L-frame joint balance 1e-4 (measured 4e-6). Skipped without CalculiX.
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { isRecord } from '@lib/isRecord';
import { HAS_CCX } from './feaTestSupport';
import { dataOf, Workspace, type Session } from './feaThermomechSupport';

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const LENGTH = 500;
const NARROW = 20;
const WIDE = 40;
const ELEMENTS = 16;
const P = 1000;

type Step = Record<string, unknown>;
type Six = readonly number[];
interface Element {
  readonly entityId: string;
  readonly element: number;
  readonly nodes: readonly number[];
  readonly start: Six;
  readonly end: Six;
  readonly endsUnreliable?: string;
}

const material: Step[] = [
  { command: 'set_units', params: { units: 'mm' } },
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
];

const bar = (alias: string, size: number[], position: number[]): Step => ({
  command: 'add_box',
  params: { size, position, anchor: 'min' },
  as: alias,
});
const fix = (alias: string, point: number[]): Step => ({
  command: 'add_fea_constraint',
  params: { analysisId: '$an', name: 'fix', kind: 'fixed', target: { entityId: `$${alias}`, facesNear: [point] } },
});
const load = (alias: string, point: number[], vector: number[], kind = 'force'): Step => ({
  command: 'add_fea_load',
  params: { analysisId: '$an', name: 'load', kind, vector, target: { entityId: `$${alias}`, facesNear: [point] } },
});

function plan(bars: Step[], extra: Step[], order: 1 | 2, globalSize: number): Step[] {
  const aliases = bars.map((step) => String(step['as']));
  return [
    ...material,
    ...bars,
    { command: 'assign_material', params: { materialName: 'st', entityIds: aliases.map((alias) => `$${alias}`) } },
    { command: 'create_analysis', params: { name: 'beam', analysisType: 'static' }, as: 'an' },
    ...aliases.map((alias) => ({
      command: 'set_part_idealization',
      params: { analysisId: '$an', entityId: `$${alias}`, idealization: 'beam' },
    })),
    ...extra,
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize, order } },
  ];
}

interface Forces {
  readonly elements: readonly Element[];
  readonly frames: readonly { readonly entityId: string; readonly axis: number[]; readonly axis1: number[]; readonly axis2: number[] }[];
  readonly data: Record<string, unknown>;
}

async function solvedForces(
  name: string,
  steps: Step[],
  extra: string[] = [],
): Promise<{ forces: Forces; session: Session; analysisId: string }> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(steps));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  await session.mesh(analysisId);
  await session.solve(analysisId);
  const { code, json } = await session.cli('fea_beam_forces', `analysisId=${analysisId}`, ...extra);
  expect(code, String(json['summary'])).toBe(0);
  const data = dataOf(json);
  return { forces: { elements: data['elements'] as Element[], frames: data['frames'] as Forces['frames'], data }, session, analysisId };
}

const box = (): Step => bar('bar', [LENGTH, NARROW, WIDE], [0, 0, 0]);
const tip = [LENGTH, NARROW / 2, WIDE / 2];
const root = [0, NARROW / 2, WIDE / 2];
const H = LENGTH / ELEMENTS;

/** The largest |difference| over the elements between the computed components and `expected(x)` (x of the element end), as a fraction of `forceScale` (N, V1, V2) or `momentScale` (T, M1, M2): the two kinds are never mixed. */
function worst(forces: Forces, expected: (x: number) => Six, forceScale: number, momentScale: number, skipLast = 0): number {
  let largest = 0;
  forces.elements.slice(0, forces.elements.length - skipLast).forEach((element, index) => {
    for (const [at, x] of [[element.start, index * H + 1e-6] as const, [element.end, (index + 1) * H - 1e-6] as const]) {
      const want = expected(x);
      at.forEach((value, component) => {
        largest = Math.max(largest, Math.abs(value - (want[component] ?? 0)) / (component < 3 ? forceScale : momentScale));
      });
    }
  });
  if (process.env['LLULL_BEAM_REPORT'] !== undefined)
    process.stderr.write(
      `section forces: worst component error ${largest.toExponential(2)} (forces of ${forceScale}, moments of ${momentScale})\n`,
    );
  return largest;
}

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('beam section forces solved by CalculiX', () => {
  for (const order of [2, 1] as const)
    it(`B3${order} cantilever, tip force along -y (the 2-axis) and along -z (the 1-axis): V = P, M = P (L - x), every other component 0`, async () => {
      const along2 = await solvedForces(`cant2-${order}`, plan([box()], [fix('bar', root), load('bar', tip, [0, -P, 0])], order, H));
      expect(along2.forces.elements).toHaveLength(ELEMENTS);
      expect(worst(along2.forces, (x) => [0, 0, P, 0, -P * (LENGTH - x), 0], P, P * LENGTH)).toBeLessThan(1e-5);
      const along1 = await solvedForces(`cant1-${order}`, plan([box()], [fix('bar', root), load('bar', tip, [0, 0, -P])], order, H));
      expect(worst(along1.forces, (x) => [0, -P, 0, 0, 0, -P * (LENGTH - x)], P, P * LENGTH)).toBeLessThan(1e-5);
      expect(along1.forces.data['forceUnit']).toBe('N');
      expect(along1.forces.data['momentUnit']).toBe('N*mm');
    }, 120_000);

  it('an axial tip force gives N = F and nothing else; a tip torque gives T; a tip moment gives a constant M1 and no shear', async () => {
    const axial = await solvedForces('axial', plan([box()], [fix('bar', root), load('bar', tip, [P, 0, 0])], 2, H));
    expect(worst(axial.forces, () => [P, 0, 0, 0, 0, 0], P, P * LENGTH)).toBeLessThan(1e-5);
    const torque = await solvedForces('torque', plan([box()], [fix('bar', root), load('bar', tip, [1e5, 0, 0], 'moment')], 2, H));
    expect(worst(torque.forces, () => [0, 0, 0, 1e5, 0, 0], 1e5 / LENGTH, 1e5)).toBeLessThan(1e-5);
    const bending = await solvedForces('bending', plan([box()], [fix('bar', root), load('bar', tip, [0, 0, 1e5], 'moment')], 2, H));
    expect(worst(bending.forces, () => [0, 0, 0, 0, 1e5, 0], 1e5 / LENGTH, 1e5)).toBeLessThan(1e-5);
  }, 240_000);

  it('a point force on a mid node (FP: 1000 N at x = 265.625, inside element 250 - 281.25): V1 = -P up to the load and 0 beyond, M2 = -P (xp - x), jumps resolved by statics', async () => {
    const xp = 265.625;
    const point = [xp, NARROW / 2, WIDE / 2];
    const { forces } = await solvedForces(
      'fp',
      plan(
        [box()],
        [
          fix('bar', root),
          {
            command: 'add_fea_load',
            params: {
              analysisId: '$an',
              name: 'load',
              kind: 'force',
              vector: [0, 0, -P],
              target: { entityId: '$bar', pointsNear: [point] },
            },
          },
        ],
        2,
        H,
      ),
    );
    const peak = P * xp;
    expect(worst(forces, (x) => [0, x < xp ? -P : 0, 0, 0, 0, x < xp ? -P * (xp - x) : 0], P, peak)).toBeLessThan(1e-5);
    expect(forces.elements[8]?.endsUnreliable).toBeUndefined();
    const extreme = (forces.data['extremes'] as Record<string, { value: number }>)['M2']?.value ?? 0;
    expect(Math.abs(extreme + peak) / peak).toBeLessThan(1e-5);
  }, 120_000);

  it('gravity on a clamped bar (FG: 9810 mm/s2 along -z): V1 = -q (L - x), M2 = -q (L - x)^2 / 2 with q = rho A g; the tip reads 0', async () => {
    const q = 7.8e-9 * NARROW * WIDE * 9810;
    const steps = plan(
      [box()],
      [fix('bar', root), { command: 'add_fea_load', params: { analysisId: '$an', name: 'g', kind: 'gravity', vector: [0, 0, -9810] } }],
      2,
      H,
    );
    const { forces } = await solvedForces('fg', steps);
    expect(worst(forces, (x) => [0, -q * (LENGTH - x), 0, 0, 0, (-q * (LENGTH - x) ** 2) / 2], q * LENGTH, q * LENGTH ** 2)).toBeLessThan(
      1e-5,
    );
  }, 120_000);

  it('a per-length line load (FQ: 1 N/mm along -z, a distributed load on every element although the deck lumps it on the nodes): V1 = -q (L - x), M2 = -q (L - x)^2 / 2', async () => {
    const lineLoad = {
      command: 'add_fea_load',
      params: {
        analysisId: '$an',
        name: 'q',
        kind: 'force',
        distribution: 'per_length',
        vector: [0, 0, -1],
        target: { entityId: '$bar', pointsNear: [[0, 10, 20]] },
      },
    };
    const { forces } = await solvedForces('fq', plan([box()], [fix('bar', root), lineLoad], 2, H));
    expect(worst(forces, (x) => [0, -(LENGTH - x), 0, 0, 0, -((LENGTH - x) ** 2) / 2], LENGTH, LENGTH ** 2)).toBeLessThan(1e-6);
  }, 120_000);

  it('a round section is integrated with its own element area: V = P and M = P (L - x) as for the rectangle', async () => {
    const steps = plan([bar('bar', [LENGTH, NARROW, WIDE], [0, 0, 0])], [], 2, H).map((step) =>
      step['command'] === 'set_part_idealization'
        ? { ...step, params: { ...(step['params'] as Step), beamSection: { kind: 'circ', diameter: 30 } } }
        : step,
    );
    const { forces } = await solvedForces('circ', [...steps, fix('bar', root), load('bar', tip, [0, -P, 0])]);
    const frame = forces.frames[0];
    const axis2 = frame?.axis2 ?? [0, 0, 0];
    const sign = Math.sign(axis2[1] ?? 1) * -1;
    expect(worst(forces, (x) => [0, 0, sign * P, 0, -sign * P * (LENGTH - x), 0], P, P * LENGTH)).toBeLessThan(1e-5);
  }, 120_000);

  it('a pipe part is refused by name (CalculiX 2.21 writes no section stress field for it)', async () => {
    const steps = plan([box()], [], 2, H).map((step) =>
      step['command'] === 'set_part_idealization'
        ? { ...step, params: { ...(step['params'] as Step), beamSection: { kind: 'pipe', outerDiameter: 30, wallThickness: 3 } } }
        : step,
    );
    const file = path.join(workspace.dir, 'pipe.plan.json');
    writeFileSync(file, JSON.stringify([...steps, fix('bar', root), load('bar', tip, [0, -P, 0])]));
    const session = workspace.open('pipe');
    const analysisId = await session.idOf(file, 'an');
    await session.mesh(analysisId);
    await session.solve(analysisId);
    const { json } = await session.cli('fea_beam_forces', `analysisId=${analysisId}`);
    expect(String(json['summary'])).toContain('FEA_BEAM_FORCES_UNAVAILABLE');
  }, 120_000);

  it('an L-frame (column 400, arm 300, vertical tip load): column N = -P and M = P B, arm V = P and M = P (B - x); the joint balances in global axes', async () => {
    const side = 20;
    const column = 400;
    const arm = 300;
    const steps = plan(
      [bar('col', [side, side, column], [0, 0, 0]), bar('arm', [arm, side, side], [side / 2, 0, column - side / 2])],
      [fix('col', [side / 2, side / 2, 0]), load('arm', [side / 2 + arm, side / 2, column], [0, 0, -P])],
      2,
      25,
    );
    const { forces } = await solvedForces('lframe', steps);
    const col = forces.elements.filter((element) => element.entityId.length > 0 && element.nodes[0] !== undefined).slice(0, column / 25);
    const arms = forces.elements.slice(column / 25);
    expect(col.length + arms.length).toBe(forces.elements.length);
    const peak = P * arm;
    for (const element of col) {
      expect(Math.abs(Math.abs(element.start[0] ?? 0) - P) / P).toBeLessThan(2e-3);
      expect(Math.abs(Math.abs(element.start[4] ?? 0) + Math.abs(element.start[5] ?? 0) - peak) / peak).toBeLessThan(2e-3);
    }
    arms.forEach((element, index) => {
      const x = (index + 1) * 25;
      expect(Math.abs(Math.hypot(element.end[1] ?? 0, element.end[2] ?? 0) - P) / P).toBeLessThan(2e-3);
      expect(Math.abs(Math.hypot(element.end[4] ?? 0, element.end[5] ?? 0) - P * (arm - x)) / peak).toBeLessThan(0.01);
    });
    const global = (element: Element, at: Six, frame: Forces['frames'][number]): { force: number[]; moment: number[] } => {
      const axes = [frame.axis, frame.axis1, frame.axis2];
      const combine = (a: number, b: number, c: number): number[] =>
        [0, 1, 2].map((k) => a * (axes[0]?.[k] ?? 0) + b * (axes[1]?.[k] ?? 0) + c * (axes[2]?.[k] ?? 0));
      expect(element.nodes.length).toBe(2);
      return { force: combine(at[0] ?? 0, at[1] ?? 0, at[2] ?? 0), moment: combine(at[3] ?? 0, at[4] ?? 0, at[5] ?? 0) };
    };
    const lastCol = col.at(-1) as Element;
    const firstArm = arms[0] as Element;
    expect(lastCol.nodes[1]).toBe(firstArm.nodes[0]);
    const colEnd = global(lastCol, lastCol.end, forces.frames[0] as Forces['frames'][number]);
    const armStart = global(firstArm, firstArm.start, forces.frames[1] as Forces['frames'][number]);
    if (process.env['LLULL_BEAM_REPORT'] !== undefined)
      process.stderr.write(
        `L-frame joint: column end ${JSON.stringify([colEnd.force, colEnd.moment])} arm start ${JSON.stringify([armStart.force, armStart.moment])}\n`,
      );
    for (let k = 0; k < 3; k++) {
      expect(Math.abs((colEnd.force[k] ?? 0) - (armStart.force[k] ?? 0)) / P).toBeLessThan(1e-4);
      expect(Math.abs((colEnd.moment[k] ?? 0) - (armStart.moment[k] ?? 0)) / peak).toBeLessThan(1e-4);
    }
    expect(isRecord(forces.data['extremes'])).toBe(true);
  }, 240_000);
});
