/**
 * Beam idealization (05 §13.x) through llull's own line mesh (no Netgen) + CalculiX 2.21, against closed forms (E 210 GPa, nu 0.3, 7800 kg/m^3), N-mm-t-s:
 * - cantilever box 500 x 20 x 40 mm, tip force 1000 N, both bending planes: tip deflection vs `hand_check cantilever` (Euler-Bernoulli + Timoshenko shear), 2 %;
 * - the same with B31 (mesh order 1) and the first bending frequency of both planes vs `hand_check cantilever_frequency`, 1 %;
 * - round and pipe sections vs the closed form of their second moment.
 * Skipped without CalculiX.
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

const E = 210000;
const NU = 0.3;
const LENGTH = 500;
const WIDE = 40;
const NARROW = 20;
const ELEMENTS = 16;

type Step = Record<string, unknown>;

function plan(
  name: string,
  geometry: Step,
  entity: Step,
  analysis: Record<string, unknown>,
  order: 1 | 2,
  extra: Step[],
  length = LENGTH,
): Step[] {
  return [
    { command: 'set_units', params: { units: 'mm' } },
    geometry,
    { command: 'create_material', params: { name: 'st', density: 0.0078 } },
    {
      command: 'add_material_model',
      params: {
        material: 'st',
        id: 'elastic',
        model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: NU, unit: '1' } },
        basis: 'company',
        source: { citation: 'test input' },
      },
    },
    { command: 'define_constitutive_set', params: { material: 'st', set: { id: 'set', elastic: 'elastic' }, makeDefault: true } },
    { command: 'assign_material', params: { materialName: 'st', entityIds: ['$bar'] } },
    { command: 'create_analysis', params: { name, ...analysis }, as: 'an' },
    { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$bar', idealization: 'beam', ...entity } },
    ...extra,
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: length / ELEMENTS, order } },
  ];
}

const box = (): Step => ({ command: 'add_box', params: { size: [LENGTH, NARROW, WIDE], position: [0, 0, 0], anchor: 'min' }, as: 'bar' });

const clamp = (point: number[]): Step => ({
  command: 'add_fea_constraint',
  params: { analysisId: '$an', name: 'fix', kind: 'fixed', target: { entityId: '$bar', facesNear: [point] } },
});

async function run(name: string, steps: Step[]): Promise<{ session: Session; analysisId: string }> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(steps));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  await session.mesh(analysisId);
  await session.solve(analysisId);
  return { session, analysisId };
}

/** Relative difference of an FE number to a `hand_check` result (the registered closed form), and whether it is within `tol`. */
async function handCheck(
  session: Session,
  check: string,
  inputs: Record<string, number>,
  compare: { quantity: string; value: number },
  tol: number,
): Promise<{ difference: number; within: boolean }> {
  const { json } = await session.cli(
    'hand_check',
    `check=${check}`,
    `inputs=${JSON.stringify(inputs)}`,
    `compare=${JSON.stringify({ ...compare, toleranceRel: tol })}`,
  );
  const comparison = dataOf(json)['comparison'];
  if (!isRecord(comparison)) throw new Error(String(json['summary']));
  if (process.env['LLULL_BEAM_REPORT'] !== undefined) console.warn(`${check} ${compare.quantity}: ${String(json['summary'])}`);
  return { difference: Number(comparison['relativeDifference']), within: comparison['withinTolerance'] === true };
}

/** Prints a measured relative difference when `LLULL_BEAM_REPORT` is set (the numbers quoted in TECHNICAL_SPEC §13). */
const note = (label: string, fe: number, exact: number): number => {
  if (process.env['LLULL_BEAM_REPORT'] !== undefined)
    console.warn(`${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(2)} %`);
  return Math.abs(fe / exact - 1);
};

const tipValue = async (session: Session, analysisId: string): Promise<number> =>
  Math.abs((await session.probes(analysisId))['tip'] ?? Number.NaN);
const tipOf = [LENGTH, NARROW / 2, WIDE / 2];
const loadAt = (vector: number[], kind = 'force'): Step => ({
  command: 'add_fea_load',
  params: { analysisId: '$an', name: 'tip', kind, vector, target: { entityId: '$bar', facesNear: [tipOf] } },
});
const probeAt = (quantity: string, point: number[] = tipOf): Step => ({
  command: 'add_result_probe',
  params: { analysisId: '$an', name: 'tip', point, quantity },
});
const rootClamp = (): Step => clamp([0, NARROW / 2, WIDE / 2]);

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('beam parts solved by CalculiX', () => {
  const planes = [
    { name: 'y (thickness 20)', vector: [0, -1000, 0], quantity: 'u_y', b: WIDE, h: NARROW },
    { name: 'z (thickness 40)', vector: [0, 0, -1000], quantity: 'u_z', b: NARROW, h: WIDE },
  ];
  for (const order of [2, 1] as const)
    for (const plane of planes)
      it(`B3${order} cantilever tip deflection, bending plane ${plane.name}, is within 2 % of hand_check cantilever`, async () => {
        const { session, analysisId } = await run(
          `static-${order}-${plane.quantity}`,
          plan('static', box(), {}, { analysisType: 'static' }, order, [rootClamp(), loadAt(plane.vector), probeAt(plane.quantity)]),
        );
        const tip = await tipValue(session, analysisId);
        const inputs = { P_N: 1000, L_mm: LENGTH, E_MPa: E, b_mm: plane.b, h_mm: plane.h, nu: NU };
        const check = await handCheck(session, 'cantilever', inputs, { quantity: 'tip_deflection_timoshenko_mm', value: tip }, 0.02);
        expect(check.within, `B3${order} ${plane.name}: ${tip} mm, ${(check.difference * 100).toFixed(2)} % off`).toBe(true);
      }, 120_000);

  it('the section orientation decides which side is the width: the same box read along y or z gives the same deflection, a swapped explicit section 4 times less', async () => {
    const solveWith = async (name: string, entity: Step): Promise<number> => {
      const { session, analysisId } = await run(
        name,
        plan('orientation', box(), entity, { analysisType: 'static' }, 2, [rootClamp(), loadAt([0, -1000, 0]), probeAt('u_y')]),
      );
      return tipValue(session, analysisId);
    };
    const geometry = await solveWith('or-geometry', { beamOrientation: [0, 0, 1] });
    const swapped = await solveWith('or-swapped', { beamOrientation: [0, 1, 0] });
    expect(swapped / geometry).toBeCloseTo(1, 6);
    const stiff = await solveWith('or-explicit', {
      beamSection: { kind: 'rect', width: NARROW, height: WIDE },
      beamOrientation: [0, 0, 1],
    });
    expect(geometry / stiff).toBeGreaterThan(3.8);
    expect(geometry / stiff).toBeLessThan(4.2);
  }, 240_000);

  it('a tip moment bends the cantilever to M L^2 / (2 E I) (rotational dofs of beam nodes, within 2 %)', async () => {
    const moment = 1e5;
    const { session, analysisId } = await run(
      'moment',
      plan('moment', box(), {}, { analysisType: 'static' }, 2, [rootClamp(), loadAt([0, 0, moment], 'moment'), probeAt('u_y')]),
    );
    const tip = await tipValue(session, analysisId);
    const inertia = (WIDE * NARROW ** 3) / 12;
    expect(note('tip moment', tip, (moment * LENGTH ** 2) / (2 * E * inertia))).toBeLessThan(0.02);
  }, 120_000);

  it('mid-span outer-fibre stress is M c / I within 3 % (peak section stress of the expanded nodes)', async () => {
    const { session, analysisId } = await run(
      'stress',
      plan('stress', box(), {}, { analysisType: 'static' }, 2, [
        rootClamp(),
        loadAt([0, -1000, 0]),
        probeAt('von_mises', [LENGTH / 2, NARROW / 2, WIDE / 2]),
      ]),
    );
    const stress = await tipValue(session, analysisId);
    const exact = (1000 * (LENGTH / 2) * (NARROW / 2)) / ((WIDE * NARROW ** 3) / 12);
    expect(note('mid-span stress', stress, exact)).toBeLessThan(0.03);
  }, 120_000);

  for (const order of [2, 1] as const)
    it(`B3${order} first bending frequencies of both planes are within 1 % of hand_check cantilever_frequency`, async () => {
      const { session, analysisId } = await run(
        `modal-${order}`,
        plan('modal', box(), {}, { analysisType: 'modal', modes: 3 }, order, [rootClamp()]),
      );
      const { json } = await session.cli('analysis_report', `analysisId=${analysisId}`);
      const results = dataOf(json)['results'];
      const frequencies = (isRecord(results) ? results['frequenciesHz'] : []) as number[];
      expect(frequencies).toHaveLength(3);
      const inputs = { E_MPa: E, rho_t_per_mm3: 7.8e-9, b_mm: WIDE, h_mm: NARROW, L_mm: LENGTH };
      const weak = await handCheck(
        session,
        'cantilever_frequency',
        inputs,
        { quantity: 'frequency_weak_axis_Hz', value: frequencies[0] ?? 0 },
        0.01,
      );
      const strong = await handCheck(
        session,
        'cantilever_frequency',
        inputs,
        { quantity: 'frequency_strong_axis_Hz', value: frequencies[1] ?? 0 },
        0.01,
      );
      expect(weak.within, `weak axis ${frequencies[0]} Hz, ${(weak.difference * 100).toFixed(2)} %`).toBe(true);
      expect(strong.within, `strong axis ${frequencies[1]} Hz, ${(strong.difference * 100).toFixed(2)} %`).toBe(true);
    }, 120_000);

  const round = (extra: Step): Step[] => [
    { command: 'set_units', params: { units: 'mm' } },
    { command: 'add_cylinder', params: { radius: 10, height: 400, axis: [1, 0, 0], position: [200, 0, 0] }, as: 'bar' },
    { command: 'create_material', params: { name: 'st', density: 0.0078 } },
    {
      command: 'add_material_model',
      params: {
        material: 'st',
        id: 'elastic',
        model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: NU, unit: '1' } },
        basis: 'company',
        source: { citation: 'test input' },
      },
    },
    { command: 'define_constitutive_set', params: { material: 'st', set: { id: 'set', elastic: 'elastic' }, makeDefault: true } },
    { command: 'assign_material', params: { materialName: 'st', entityIds: ['$bar'] } },
    { command: 'create_analysis', params: { name: 'round', analysisType: 'static' }, as: 'an' },
    { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$bar', idealization: 'beam', ...extra } },
    {
      command: 'add_fea_constraint',
      params: { analysisId: '$an', name: 'fix', kind: 'fixed', target: { entityId: '$bar', facesNear: [[0, 0, 0]] } },
    },
    {
      command: 'add_fea_load',
      params: {
        analysisId: '$an',
        name: 'tip',
        kind: 'force',
        vector: [0, -1000, 0],
        target: { entityId: '$bar', facesNear: [[400, 0, 0]] },
      },
    },
    { command: 'add_result_probe', params: { analysisId: '$an', name: 'tip', point: [400, 0, 0], quantity: 'u_y' } },
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: 25, order: 2 } },
  ];

  it('a cylinder is a circular beam and a pipe section is hollow: tip deflections within 3 % of P L^3 / (3 E I)', async () => {
    const solid = await run('round', round({}));
    const outer = 20;
    const wall = 2;
    const exact = (inertia: number): number => (1000 * 400 ** 3) / (3 * E * inertia);
    expect(note('circ', await tipValue(solid.session, solid.analysisId), exact((Math.PI * 10 ** 4) / 4))).toBeLessThan(0.03);
    const pipe = await run('pipe', round({ beamSection: { kind: 'pipe', outerDiameter: outer, wallThickness: wall } }));
    const hollow = (Math.PI * (outer ** 4 - (outer - 2 * wall) ** 4)) / 64;
    expect(note('pipe', await tipValue(pipe.session, pipe.analysisId), exact(hollow))).toBeLessThan(0.03);
  }, 240_000);

  it('a beam 20 m from the origin maps its results (the .frd keeps 6 significant digits), within 2 % of hand_check cantilever', async () => {
    const offset = 20000;
    const farBox: Step = {
      command: 'add_box',
      params: { size: [LENGTH, NARROW, WIDE], position: [offset, 0, 0], anchor: 'min' },
      as: 'bar',
    };
    const tip = [offset + LENGTH, NARROW / 2, WIDE / 2];
    const { session, analysisId } = await run(
      'far',
      plan('far', farBox, {}, { analysisType: 'static' }, 2, [
        clamp([offset, NARROW / 2, WIDE / 2]),
        {
          command: 'add_fea_load',
          params: { analysisId: '$an', name: 'tip', kind: 'force', vector: [0, -1000, 0], target: { entityId: '$bar', facesNear: [tip] } },
        },
        probeAt('u_y', tip),
      ]),
    );
    const value = await tipValue(session, analysisId);
    const check = await handCheck(
      session,
      'cantilever',
      { P_N: 1000, L_mm: LENGTH, E_MPa: E, b_mm: WIDE, h_mm: NARROW, nu: NU },
      { quantity: 'tip_deflection_timoshenko_mm', value },
      0.02,
    );
    expect(check.within, `${value} mm, ${(check.difference * 100).toFixed(2)} % off`).toBe(true);
  }, 120_000);

  it('turning the part about its axis after idealizing re-reads the section: 4 times stiffer in y, within 2 % of hand_check', async () => {
    const centred: Step = {
      command: 'add_box',
      params: { size: [LENGTH, NARROW, WIDE], position: [LENGTH / 2, NARROW / 2, WIDE / 2] },
      as: 'bar',
    };
    const tip = [LENGTH, NARROW / 2, WIDE / 2];
    const { session, analysisId } = await run(
      'turned',
      plan('turned', centred, {}, { analysisType: 'static' }, 2, [
        { command: 'rotate_entity', params: { id: '$bar', delta: [Math.PI / 2, 0, 0] } },
        clamp([0, NARROW / 2, WIDE / 2]),
        {
          command: 'add_fea_load',
          params: { analysisId: '$an', name: 'tip', kind: 'force', vector: [0, -1000, 0], target: { entityId: '$bar', facesNear: [tip] } },
        },
        probeAt('u_y', tip),
      ]),
    );
    const value = await tipValue(session, analysisId);
    const check = await handCheck(
      session,
      'cantilever',
      { P_N: 1000, L_mm: LENGTH, E_MPa: E, b_mm: NARROW, h_mm: WIDE, nu: NU },
      { quantity: 'tip_deflection_timoshenko_mm', value },
      0.02,
    );
    expect(check.within, `${value} mm, ${(check.difference * 100).toFixed(2)} % off`).toBe(true);
  }, 120_000);

  for (const [label, point] of [
    ['on the corner', [LENGTH / 2, NARROW, WIDE]],
    ['0.1 mm off the corner (6-digit coordinates)', [LENGTH / 2, NARROW - 0.1, WIDE - 0.1]],
  ] as const)
    it(`a force on a long edge (${label}) is a line load: tip deflection P L^3 / (8 E I) + shear, within 2 %`, async () => {
      const { session, analysisId } = await run(
        `edge-${label.length}`,
        plan('edge', box(), {}, { analysisType: 'static' }, 2, [
          rootClamp(),
          {
            command: 'add_fea_load',
            params: {
              analysisId: '$an',
              name: 'line',
              kind: 'force',
              vector: [0, -1000, 0],
              target: { entityId: '$bar', edgesNear: [point] },
            },
          },
          probeAt('u_y'),
        ]),
      );
      const inertia = (WIDE * NARROW ** 3) / 12;
      const area = WIDE * NARROW;
      const exact = (1000 * LENGTH ** 3) / (8 * E * inertia) + (1000 * LENGTH) / (2 * (5 / 6) * (E / (2 * (1 + NU))) * area);
      expect(note('edge line load', await tipValue(session, analysisId), exact)).toBeLessThan(0.02);
    }, 120_000);

  it('a root support given 1 mm inside the end (edgesNear on the top face) is the end edge, not the whole member: cantilever deflection within 2 %', async () => {
    const tip = [LENGTH, NARROW / 2, WIDE / 2];
    const { session, analysisId } = await run(
      'rootedge',
      plan('rootedge', box(), {}, { analysisType: 'static' }, 2, [
        {
          command: 'add_fea_constraint',
          params: { analysisId: '$an', name: 'fix', kind: 'fixed', target: { entityId: '$bar', edgesNear: [[1, NARROW, WIDE / 2]] } },
        },
        {
          command: 'add_fea_load',
          params: { analysisId: '$an', name: 'tip', kind: 'force', vector: [0, -1000, 0], target: { entityId: '$bar', facesNear: [tip] } },
        },
        probeAt('u_y', tip),
      ]),
    );
    const value = await tipValue(session, analysisId);
    const check = await handCheck(
      session,
      'cantilever',
      { P_N: 1000, L_mm: LENGTH, E_MPa: E, b_mm: WIDE, h_mm: NARROW, nu: NU },
      { quantity: 'tip_deflection_timoshenko_mm', value },
      0.02,
    );
    expect(check.within, `${value} mm, ${(check.difference * 100).toFixed(2)} % off`).toBe(true);
  }, 120_000);

  it('self weight (gravity on beam elements): tip deflection w L^4 / (8 E I) within 3 %', async () => {
    const { session, analysisId } = await run(
      'gravity',
      plan('gravity', box(), {}, { analysisType: 'static' }, 2, [
        rootClamp(),
        { command: 'add_fea_load', params: { analysisId: '$an', name: 'g', kind: 'gravity', vector: [0, -9810, 0] } },
        probeAt('u_y'),
      ]),
    );
    const inertia = (WIDE * NARROW ** 3) / 12;
    const weight = 7.8e-9 * WIDE * NARROW * 9810;
    expect(note('self weight', await tipValue(session, analysisId), (weight * LENGTH ** 4) / (8 * E * inertia))).toBeLessThan(0.03);
  }, 120_000);

  for (const order of [2, 1] as const)
    it(`B3${order} fixed-free column buckles at pi^2 E I / (4 L^2) within 2 % (hand_check euler_column)`, async () => {
      const length = 300;
      const side = 10;
      const column: Step = { command: 'add_box', params: { size: [length, side, side], position: [0, 0, 0], anchor: 'min' }, as: 'bar' };
      const { session, analysisId } = await run(
        `buckling-${order}`,
        plan(
          'buckling',
          column,
          {},
          { analysisType: 'buckling', modes: 1 },
          order,
          [
            clamp([0, side / 2, side / 2]),
            {
              command: 'add_fea_load',
              params: {
                analysisId: '$an',
                name: 'P',
                kind: 'force',
                vector: [-1000, 0, 0],
                target: { entityId: '$bar', facesNear: [[length, side / 2, side / 2]] },
              },
            },
          ],
          length,
        ),
      );
      const { json } = await session.cli('analysis_report', `analysisId=${analysisId}`);
      const results = dataOf(json)['results'];
      const factor = ((isRecord(results) ? results['bucklingFactors'] : []) as number[])[0] ?? Number.NaN;
      const check = await handCheck(
        session,
        'euler_column',
        { L_mm: length, E_MPa: E, b_mm: side, h_mm: side, K: 2 },
        { quantity: 'critical_load_N', value: factor * 1000 },
        0.02,
      );
      expect(check.within, `factor ${factor}, ${(check.difference * 100).toFixed(2)} % off`).toBe(true);
    }, 120_000);
});
