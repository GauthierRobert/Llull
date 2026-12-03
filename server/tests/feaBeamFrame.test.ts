/**
 * Beam frames and line loads (05 §13.x) through llull's own line mesh + CalculiX 2.21, against closed forms (E 210 GPa, nu 0.3), N-mm-t-s, sections 20 x 20 mm:
 * - L-frame (column H = 400 clamped at the base, arm B = 300, rigid joint), vertical tip load P: unit-load / Castigliano delta = P B^3 / (3 E I) + P B^2 H / (E I) + P H / (E A) + P B / (k G A);
 * - T-joint (stem H = 400 clamped, bar of 2 B = 600 resting on the stem top at mid-span, P at one bar end): the same closed form (the unloaded arm only follows the joint rotation);
 * - portal frame (columns H = 400 clamped, beam B = 400, sway load F at the top left): delta = F H^3 (4 + 6k) / (24 E I (1 + 6k)) + F H / (2 k G A), k = (I / B) / (I / H);
 * - cantilever 500 x 20 x 40 under a per-length line load w: w L^4 / (8 E I) + w L^2 / (2 k G A); simply supported: 5 w L^4 / (384 E I) + w L^2 / (8 k G A).
 * Tolerance 2 % (3 % for the portal: joint zones of the 3D expansion). Skipped without CalculiX.
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { HAS_CCX } from './feaTestSupport';
import { isRecord } from '@lib/isRecord';
import { dataOf, Workspace, type Session } from './feaThermomechSupport';

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const E = 210000;
const NU = 0.3;
const G = E / (2 * (1 + NU));
const K = 5 / 6;
const SIDE = 20;
const AREA = SIDE * SIDE;
const INERTIA = SIDE ** 4 / 12;
const P = 1000;

type Step = Record<string, unknown>;

const material: Step[] = [
  { command: 'set_units', params: { units: 'mm' } },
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
];

const bar = (alias: string, size: number[], position: number[]): Step => ({
  command: 'add_box',
  params: { size, position, anchor: 'min' },
  as: alias,
});

/** Frame plan: `bars` (alias -> box), all beams of one static analysis, then `extra` steps (supports, loads, probes). */
function frame(bars: Step[], extra: Step[], order: 1 | 2 = 2, globalSize = 25): Step[] {
  const aliases = bars.map((step) => String(step['as']));
  return [
    ...material,
    ...bars,
    { command: 'assign_material', params: { materialName: 'st', entityIds: aliases.map((alias) => `$${alias}`) } },
    { command: 'create_analysis', params: { name: 'frame', analysisType: 'static' }, as: 'an' },
    ...aliases.map((alias) => ({
      command: 'set_part_idealization',
      params: { analysisId: '$an', entityId: `$${alias}`, idealization: 'beam' },
    })),
    ...extra,
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize, order } },
  ];
}

const support = (alias: string, point: number[], name = 'fix'): Step => ({
  command: 'add_fea_constraint',
  params: { analysisId: '$an', name, kind: 'fixed', target: { entityId: `$${alias}`, facesNear: [point] } },
});
const force = (alias: string, point: number[], vector: number[]): Step => ({
  command: 'add_fea_load',
  params: { analysisId: '$an', name: 'load', kind: 'force', vector, target: { entityId: `$${alias}`, facesNear: [point] } },
});
const probe = (quantity: string, point: number[]): Step => ({
  command: 'add_result_probe',
  params: { analysisId: '$an', name: 'tip', point, quantity },
});

async function solved(name: string, steps: Step[]): Promise<{ session: Session; analysisId: string; tip: number; meshSummary: string }> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(steps));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  const meshed = await session.cli('fea_mesh', `analysisId=${analysisId}`);
  expect(meshed.code, String(meshed.json['summary'])).toBe(0);
  await session.solve(analysisId);
  const tip = Math.abs((await session.probes(analysisId))['tip'] ?? Number.NaN);
  return { session, analysisId, tip, meshSummary: String(meshed.json['summary']) };
}

const note = (label: string, fe: number, exact: number): number => {
  if (process.env['LLULL_BEAM_REPORT'] !== undefined)
    console.warn(`${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(2)} %`);
  return Math.abs(fe / exact - 1);
};

/** Tip deflection of the L-frame / T-joint: bending of the arm, bending of the column under the constant moment P B, axial shortening, arm shear. */
const lFrameTip = (arm: number, column: number): number =>
  (P * arm ** 3) / (3 * E * INERTIA) + (P * arm ** 2 * column) / (E * INERTIA) + (P * column) / (E * AREA) + (P * arm) / (K * G * AREA);

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('beam frames and line loads solved by CalculiX', () => {
  const column = 400;
  const arm = 300;

  it('L-frame with a rigid joint: tip deflection within 2 % of the unit-load closed form; the summary states the joint and its tolerance', async () => {
    const steps = frame(
      [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('arm', [arm, SIDE, SIDE], [SIDE / 2, 0, column - SIDE / 2])],
      [
        support('col', [SIDE / 2, SIDE / 2, 0]),
        force('arm', [SIDE / 2 + arm, SIDE / 2, column], [0, 0, -P]),
        probe('u_z', [SIDE / 2 + arm, SIDE / 2, column]),
      ],
    );
    const { tip, meshSummary } = await solved('lframe', steps);
    expect(meshSummary).toContain('1 rigid joint(s)');
    expect(meshSummary).toContain('joint tolerance 0.02 mm');
    expect(note('L-frame tip', tip, lFrameTip(arm, column))).toBeLessThan(0.02);
  }, 240_000);

  it('T-joint (the stem ends in the interior of the bar, which is split there): the same closed form within 2 %', async () => {
    const steps = frame(
      [bar('stem', [SIDE, SIDE, column], [arm - SIDE / 2, 0, 0]), bar('bar', [2 * arm, SIDE, SIDE], [0, 0, column - SIDE / 2])],
      [support('stem', [arm, SIDE / 2, 0]), force('bar', [0, SIDE / 2, column], [0, 0, -P]), probe('u_z', [0, SIDE / 2, column])],
    );
    const { tip, meshSummary } = await solved('tjoint', steps);
    expect(meshSummary).toContain('1 rigid joint(s)');
    expect(note('T-joint tip', tip, lFrameTip(arm, column))).toBeLessThan(0.02);
  }, 240_000);

  it('abutting boxes (the arm face touches the column side, axes 10 mm apart) join by contact: the arm end is moved onto the column axis, the centre-line L-frame closed form within 2 %', async () => {
    const steps = frame(
      [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('arm', [arm - SIDE / 2, SIDE, SIDE], [SIDE, 0, column - SIDE / 2])],
      [
        support('col', [SIDE / 2, SIDE / 2, 0]),
        force('arm', [SIDE / 2 + arm, SIDE / 2, column], [0, 0, -P]),
        probe('u_z', [SIDE / 2 + arm, SIDE / 2, column]),
      ],
    );
    const { tip, meshSummary } = await solved('abutting', steps);
    expect(meshSummary).toContain('contact joint');
    expect(meshSummary).toContain('moved 10 mm onto its axis');
    expect(note('abutting L-frame tip', tip, lFrameTip(arm, column))).toBeLessThan(0.02);
  }, 240_000);

  it('an arm that misses the column axis by 1 mm (inside the section) joins by contact: the L-frame closed form within 2 %', async () => {
    const steps = frame(
      [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('arm', [arm, SIDE, SIDE], [SIDE / 2, 1, column - SIDE / 2])],
      [
        support('col', [SIDE / 2, SIDE / 2, 0]),
        force('arm', [SIDE / 2 + arm, SIDE / 2 + 1, column], [0, 0, -P]),
        probe('u_z', [SIDE / 2 + arm, SIDE / 2 + 1, column]),
      ],
    );
    const { tip, meshSummary } = await solved('misaligned', steps);
    expect(meshSummary).toContain('moved 1 mm onto its axis');
    expect(note('misaligned L-frame tip', tip, lFrameTip(arm, column))).toBeLessThan(0.02);
  }, 240_000);

  for (const offset of [1, 15])
    it(`a member tilted by a contact join (${offset} mm miss along its 1-axis) keeps a consistent section frame: twisted by the arm, its transverse axis displacement matches the tilt coupling M (L/2)^2 / (2 E I), M = P arm sin(tilt), within 5 %`, async () => {
      const length = 500;
      const inertia = (40 * SIDE ** 3) / 12;
      const middle = [250, SIDE / 2, SIDE + offset / 2];
      const steps = frame(
        [bar('A', [length, SIDE, 40], [0, 0, 0]), bar('B', [SIDE, length, 40], [length - SIDE / 2, SIDE / 2, offset])],
        [support('A', [0, SIDE / 2, SIDE]), force('B', [length, SIDE / 2 + length, SIDE + offset], [0, 0, -P]), probe('u_y', middle)],
      );
      const { tip: transverse } = await solved(`tilted-${offset}`, steps);
      const tilt = Math.atan(offset / length);
      const exact = (P * length * Math.sin(tilt) * (length / 2) ** 2) / (2 * E * inertia);
      expect(note(`tilted ${offset} mm transverse u_y`, transverse, exact)).toBeLessThan(0.05);
    }, 240_000);

  it('a modal L-frame misaligned by 1 mm has no rigid-body modes: its lowest frequencies are within 1.5 % of the aligned frame', async () => {
    const modal = async (name: string, offset: number): Promise<number[]> => {
      const steps = frame(
        [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('arm', [arm, SIDE, SIDE], [SIDE / 2, offset, column - SIDE / 2])],
        [support('col', [SIDE / 2, SIDE / 2, 0])],
      ).map((step) =>
        step['command'] === 'create_analysis' ? { ...step, params: { name: 'frame', analysisType: 'modal', modes: 3 } } : step,
      );
      const file = path.join(workspace.dir, `${name}.plan.json`);
      writeFileSync(file, JSON.stringify(steps));
      const session = workspace.open(name);
      const analysisId = await session.idOf(file, 'an');
      await session.mesh(analysisId);
      await session.solve(analysisId);
      const { json } = await session.cli('analysis_report', `analysisId=${analysisId}`);
      const results = dataOf(json)['results'];
      return (isRecord(results) ? results['frequenciesHz'] : []) as number[];
    };
    const aligned = await modal('modal-aligned', 0);
    const misaligned = await modal('modal-misaligned', 1);
    expect(aligned).toHaveLength(3);
    expect(misaligned[0]).toBeGreaterThan(1);
    misaligned.forEach((frequency, index) =>
      expect(note(`mode ${index + 1}`, frequency, aligned[index] ?? Number.NaN)).toBeLessThan(0.015),
    );
  }, 240_000);

  it('a frame whose supports leave a rotation free (pinned base only) is refused by name before any solve', async () => {
    const steps = frame(
      [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('arm', [arm, SIDE, SIDE], [SIDE / 2, 0, column - SIDE / 2])],
      [
        {
          command: 'add_fea_constraint',
          params: { analysisId: '$an', name: 'pin', kind: 'pinned', target: { entityId: '$col', facesNear: [[SIDE / 2, SIDE / 2, 0]] } },
        },
        force('arm', [SIDE / 2 + arm, SIDE / 2, column], [0, 0, -P]),
      ],
    );
    const file = path.join(workspace.dir, 'mechanism.plan.json');
    writeFileSync(file, JSON.stringify(steps));
    const session = workspace.open('mechanism');
    const analysisId = await session.idOf(file, 'an');
    const meshed = await session.cli('fea_mesh', `analysisId=${analysisId}`);
    expect(meshed.code).not.toBe(0);
    expect(String(meshed.json['summary'])).toContain('FEA_BEAM_STRUCTURE_FLOATING');
    expect(String(meshed.json['summary'])).toContain('rotation about the axis');
  }, 120_000);

  it('portal frame (two clamped columns and a beam, rigid joints): sway under a lateral load within 3 % of the slope-deflection closed form', async () => {
    const span = 400;
    const stiffnessRatio = INERTIA / span / (INERTIA / column);
    const sway =
      (P * column ** 3 * (4 + 6 * stiffnessRatio)) / (24 * E * INERTIA * (1 + 6 * stiffnessRatio)) + (P * column) / (2 * K * G * AREA);
    const steps = frame(
      [
        bar('left', [SIDE, SIDE, column], [-SIDE / 2, 0, 0]),
        bar('right', [SIDE, SIDE, column], [span - SIDE / 2, 0, 0]),
        bar('beam', [span, SIDE, SIDE], [0, 0, column - SIDE / 2]),
      ],
      [
        support('left', [0, SIDE / 2, 0], 'fix left'),
        support('right', [span, SIDE / 2, 0], 'fix right'),
        force('left', [0, SIDE / 2, column], [P, 0, 0]),
        probe('u_x', [0, SIDE / 2, column]),
      ],
    );
    const { tip, meshSummary } = await solved('portal', steps);
    expect(meshSummary).toContain('2 rigid joint(s)');
    expect(note('portal sway', tip, sway)).toBeLessThan(0.03);
  }, 240_000);

  it('a separate structure without a support is refused by name', async () => {
    const steps = frame(
      [bar('col', [SIDE, SIDE, column], [0, 0, 0]), bar('apart', [arm, SIDE, SIDE], [500, 0, 0])],
      [support('col', [SIDE / 2, SIDE / 2, 0]), force('col', [SIDE / 2, SIDE / 2, column], [P, 0, 0])],
    );
    const file = path.join(workspace.dir, 'floating.plan.json');
    writeFileSync(file, JSON.stringify(steps));
    const session = workspace.open('floating');
    const analysisId = await session.idOf(file, 'an');
    const meshed = await session.cli('fea_mesh', `analysisId=${analysisId}`);
    expect(meshed.code).not.toBe(0);
    expect(String(meshed.json['summary'])).toContain('FEA_BEAM_STRUCTURE_FLOATING');
  }, 120_000);

  const box = (): Step => bar('bar', [500, SIDE, 40], [0, 0, 0]);
  const lineLoad = (w: number): Step => ({
    command: 'add_fea_load',
    params: {
      analysisId: '$an',
      name: 'line',
      kind: 'force',
      distribution: 'per_length',
      vector: [0, -w, 0],
      target: { entityId: '$bar', pointsNear: [[0, SIDE / 2, 20]] },
    },
  });
  const barInertia = (40 * SIDE ** 3) / 12;
  const barArea = 40 * SIDE;
  const w = 2;

  for (const order of [2, 1] as const)
    it(`B3${order} cantilever under a per-length line load: tip deflection within 2 % of w L^4 / (8 E I) + shear`, async () => {
      const exact = (w * 500 ** 4) / (8 * E * barInertia) + (w * 500 ** 2) / (2 * K * G * barArea);
      const { tip } = await solved(
        `line-cantilever-${order}`,
        frame([box()], [support('bar', [0, SIDE / 2, 20]), lineLoad(w), probe('u_y', [500, SIDE / 2, 20])], order, 500 / 16),
      );
      expect(note(`line load cantilever B3${order}`, tip, exact)).toBeLessThan(0.02);
    }, 120_000);

  it('simply supported beam under a per-length line load: mid-span deflection within 2 % of 5 w L^4 / (384 E I) + w L^2 / (8 k G A)', async () => {
    const exact = (5 * w * 500 ** 4) / (384 * E * barInertia) + (w * 500 ** 2) / (8 * K * G * barArea);
    const pin = (point: number[], dofs: Record<string, number>, name: string): Step => ({
      command: 'add_fea_constraint',
      params: { analysisId: '$an', name, kind: 'displacement', dofs, target: { entityId: '$bar', facesNear: [point] } },
    });
    const { tip } = await solved(
      'line-supported',
      frame(
        [box()],
        [
          pin([0, SIDE / 2, 20], { ux: 0, uy: 0, uz: 0, rx: 0 }, 'left'),
          pin([500, SIDE / 2, 20], { uy: 0, uz: 0 }, 'right'),
          lineLoad(w),
          probe('u_y', [250, SIDE / 2, 20]),
        ],
        2,
        500 / 16,
      ),
    );
    expect(note('line load supported', tip, exact)).toBeLessThan(0.02);
  }, 120_000);
});
