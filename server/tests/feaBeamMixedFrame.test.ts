/**
 * Beam frames whose joined members differ in section and orientation (05 §13.x), through llull's own line mesh + CalculiX 2.21, against closed forms
 * (E 210 GPa, nu 0.3, k = 5/6), N-mm-t-s, B32 25 mm. Skipped without CalculiX.
 * - L-frame (column H = 400 clamped, arm B = 300 along x, vertical tip load P along -z, bending about y): the unit-load / Castigliano delta =
 *   P B^3 / (3 E Ia) + P B^2 H / (E Ic) + P H / (E Ac) + P B / (k G Aa), Ia / Ic the second moments of the arm / column about y (their z / x depths).
 * - portal (columns 20 x 20 clamped, H = B = 400, beam deeper or wider than the columns): slope-deflection sway F H^3 (4 + 6k) / (24 E Ic (1 + 6k)) + F H / (2 k G Ac)
 *   with k = Ib H / (Ic B), plus the overturning term 2 F H^3 / (E Ac B^2) (axial shortening of the columns turns the whole frame).
 * - rect joined to circ: the same L-frame closed form with I = pi d^4 / 64, A = pi d^2 / 4 for the round member.
 * - joint balance (`fea_beam_forces`): the end forces / moments of all members at a joint plus the external load sum to zero in global axes (1e-4 of the moment);
 *   with an external moment M at a joint of three members clamped at their far ends, member i takes M K_i / sum K, K_i = 4 E I_i (1 + phi / 4) / (L_i (1 + phi)),
 *   phi = 12 E I_i / (k G A_i L_i^2) (Timoshenko stiffness of a member clamped far away).
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { HAS_CCX } from './feaTestSupport';
import { isRecord } from '@lib/isRecord';
import { dataOf, Workspace } from './feaThermomechSupport';

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const E = 210000;
const G = E / (2 * (1 + 0.3));
const K = 5 / 6;
const P = 1000;
const H = 400;
const B = 300;

type Step = Record<string, unknown>;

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
const rod = (alias: string, diameter: number, length: number, axis: number[], center: number[]): Step => ({
  command: 'add_cylinder',
  params: { radius: diameter / 2, height: length, axis, position: center },
  as: alias,
});
const fix = (alias: string, point: number[], name = 'fix'): Step => ({
  command: 'add_fea_constraint',
  params: { analysisId: '$an', name, kind: 'fixed', target: { entityId: `$${alias}`, facesNear: [point] } },
});
const load = (alias: string, point: number[], vector: number[], kind = 'force'): Step => ({
  command: 'add_fea_load',
  params: { analysisId: '$an', name: 'load', kind, vector, target: { entityId: `$${alias}`, facesNear: [point] } },
});
const probe = (point: number[], quantity: string): Step => ({
  command: 'add_result_probe',
  params: { analysisId: '$an', name: 'tip', point, quantity },
});

function plan(parts: Step[], extra: Step[]): Step[] {
  const aliases = parts.map((step) => String(step['as']));
  return [
    ...material,
    ...parts,
    { command: 'assign_material', params: { materialName: 'st', entityIds: aliases.map((alias) => `$${alias}`) } },
    { command: 'create_analysis', params: { name: 'frame', analysisType: 'static' }, as: 'an' },
    ...aliases.map((alias) => ({
      command: 'set_part_idealization',
      params: { analysisId: '$an', entityId: `$${alias}`, idealization: 'beam' },
    })),
    ...extra,
    { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: 25, order: 2 } },
  ];
}

async function run(
  name: string,
  steps: Step[],
  quantities: string[] = [],
): Promise<{ values: Record<string, number>; summary: string; analysisId: string; session: ReturnType<Workspace['open']> }> {
  const file = path.join(workspace.dir, `${name}.plan.json`);
  writeFileSync(file, JSON.stringify(steps));
  const session = workspace.open(name);
  const analysisId = await session.idOf(file, 'an');
  const meshed = await session.cli('fea_mesh', `analysisId=${analysisId}`);
  expect(meshed.code, String(meshed.json['summary'])).toBe(0);
  await session.solve(analysisId);
  const probes = quantities.length > 0 ? await session.probes(analysisId) : {};
  return { values: probes, summary: String(meshed.json['summary']), analysisId, session };
}

const report = (label: string, fe: number, exact: number): number => {
  if (process.env['LLULL_BEAM_REPORT'] !== undefined)
    process.stderr.write(`${label}: FE ${fe} vs ${exact}: ${(((fe - exact) / exact) * 100).toFixed(2)} %\n`);
  return Math.abs(fe / exact - 1);
};

interface Section {
  readonly area: number;
  readonly inertia: number;
}
/** Rectangle `along` x (the dimension in the x direction for the column, in y for the arm) x `depth` (bending depth): inertia about the bending axis = width depth^3 / 12. */
const rect = (width: number, depth: number): Section => ({ area: width * depth, inertia: (width * depth ** 3) / 12 });
const round = (diameter: number): Section => ({ area: (Math.PI * diameter ** 2) / 4, inertia: (Math.PI * diameter ** 4) / 64 });

const lFrameTip = (arm: Section, column: Section): number =>
  (P * B ** 3) / (3 * E * arm.inertia) +
  (P * B ** 2 * H) / (E * column.inertia) +
  (P * H) / (E * column.area) +
  (P * B) / (K * G * arm.area);

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('beam frames with members of different sections and orientations solved by CalculiX', () => {
  /** Column (bx along x, by along y; bending about y uses bx as the depth), arm along +x (ay along y, az along z = the bending depth), centred on the column axis. */
  const cases: { label: string; bx: number; by: number; ay: number; az: number }[] = [
    { label: 'column 20 x 40 (weak about y), arm 20 x 20', bx: 20, by: 40, ay: 20, az: 20 },
    { label: 'column turned (40 x 20, strong about y), arm 20 x 20', bx: 40, by: 20, ay: 20, az: 20 },
    { label: 'column 20 x 20, arm 20 wide x 40 deep', bx: 20, by: 20, ay: 20, az: 40 },
    { label: 'column 20 x 20, arm turned 90 degrees (40 wide x 20 deep)', bx: 20, by: 20, ay: 40, az: 20 },
    { label: 'column 40 x 20, arm turned (40 wide x 20 deep)', bx: 40, by: 20, ay: 40, az: 20 },
  ];
  cases.forEach(({ label, bx, by, ay, az }, index) =>
    it(`L-frame, ${label}: tip deflection within 2 % of the unit-load closed form`, async () => {
      const tipPoint = [bx / 2 + B, by / 2, H];
      const steps = plan(
        [bar('col', [bx, by, H], [0, 0, 0]), bar('arm', [B, ay, az], [bx / 2, by / 2 - ay / 2, H - az / 2])],
        [fix('col', [bx / 2, by / 2, 0]), load('arm', tipPoint, [0, 0, -P]), probe(tipPoint, 'u_z')],
      );
      const { values, summary } = await run(`mixed-l-${index}`, steps, ['u_z']);
      expect(summary).toContain('1 rigid joint(s)');
      const exact = lFrameTip({ area: ay * az, inertia: (ay * az ** 3) / 12 }, { area: bx * by, inertia: (by * bx ** 3) / 12 });
      expect(report(`L-frame ${label}`, Math.abs(values['tip'] ?? Number.NaN), exact)).toBeLessThan(0.02);
    }, 240_000),
  );

  const span = 400;
  const portals: { label: string; ay: number; az: number }[] = [
    { label: 'beam 20 x 20 (k = 1, control: all sections equal)', ay: 20, az: 20 },
    { label: 'beam 20 wide x 40 deep (k = 8)', ay: 20, az: 40 },
    { label: 'beam 40 wide x 20 deep (k = 2)', ay: 40, az: 20 },
  ];
  portals.forEach(({ label, ay, az }) =>
    it(`portal, columns 20 x 20, ${label}: sway within 3 % of the slope-deflection closed form`, async () => {
      const column = rect(20, 20);
      const beam = (ay * az ** 3) / 12;
      const k = (beam * H) / (column.inertia * span);
      const sway =
        (P * H ** 3 * (4 + 6 * k)) / (24 * E * column.inertia * (1 + 6 * k)) +
        (P * H) / (2 * K * G * column.area) +
        (2 * P * H ** 3) / (E * column.area * span ** 2);
      const steps = plan(
        [
          bar('left', [20, 20, H], [-10, 0, 0]),
          bar('right', [20, 20, H], [span - 10, 0, 0]),
          bar('beam', [span, ay, az], [0, 10 - ay / 2, H - az / 2]),
        ],
        [
          fix('left', [0, 10, 0], 'fix left'),
          fix('right', [span, 10, 0], 'fix right'),
          load('left', [0, 10, H], [P, 0, 0]),
          probe([0, 10, H], 'u_x'),
        ],
      );
      const { values, summary } = await run(`mixed-portal-${ay}-${az}`, steps, ['u_x']);
      expect(summary).toContain('2 rigid joint(s)');
      expect(report(`portal ${label}`, Math.abs(values['tip'] ?? Number.NaN), sway)).toBeLessThan(0.03);
    }, 240_000),
  );

  it('rect column 20 x 40 joined to a circ arm (d = 24): tip deflection within 2 % of the L-frame closed form', async () => {
    const tipPoint = [10 + B, 20, H];
    const steps = plan(
      [bar('col', [20, 40, H], [0, 0, 0]), rod('arm', 24, B, [1, 0, 0], [10 + B / 2, 20, H])],
      [fix('col', [10, 20, 0]), load('arm', tipPoint, [0, 0, -P]), probe(tipPoint, 'u_z')],
    );
    const { values, summary } = await run('mixed-rect-circ', steps, ['u_z']);
    expect(summary).toContain('1 rigid joint(s)');
    const exact = lFrameTip(round(24), { area: 800, inertia: (40 * 20 ** 3) / 12 });
    expect(report('rect column + circ arm', Math.abs(values['tip'] ?? Number.NaN), exact)).toBeLessThan(0.02);
  }, 240_000);

  it('circ column d = 30 joined to a rect arm 20 x 20: tip deflection within 2 % of the L-frame closed form', async () => {
    const tipPoint = [B, 0, H];
    const steps = plan(
      [rod('col', 30, H, [0, 0, 1], [0, 0, H / 2]), bar('arm', [B, 20, 20], [0, -10, H - 10])],
      [fix('col', [0, 0, 0]), load('arm', tipPoint, [0, 0, -P]), probe(tipPoint, 'u_z')],
    );
    const { values, summary } = await run('mixed-circ-rect', steps, ['u_z']);
    expect(summary).toContain('1 rigid joint(s)');
    const exact = lFrameTip(rect(20, 20), round(30));
    expect(report('circ column + rect arm', Math.abs(values['tip'] ?? Number.NaN), exact)).toBeLessThan(0.02);
  }, 240_000);
});

interface Six {
  readonly [index: number]: number;
}
interface ElementForces {
  readonly entityId: string;
  readonly nodes: readonly number[];
  readonly start: Six;
  readonly end: Six;
}
interface Frame {
  readonly entityId: string;
  readonly axis: number[];
  readonly axis1: number[];
  readonly axis2: number[];
}
interface JointMember {
  readonly entityId: string;
  readonly force: number[];
  readonly moment: number[];
}

/** Force and moment (global axes, about the joint) that each member exerts ON the joint node: +side values of a member starting there, minus the -side values of one ending there. */
function jointMembers(data: Record<string, unknown>, joint: number): JointMember[] {
  const elements = data['elements'] as ElementForces[];
  const frames = data['frames'] as Frame[];
  const members: JointMember[] = [];
  for (const element of elements) {
    const atStart = element.nodes[0] === joint;
    if (!atStart && element.nodes[1] !== joint) continue;
    const local = atStart ? element.start : element.end;
    const sign = atStart ? 1 : -1;
    const frame = frames.find((candidate) => candidate.entityId === element.entityId) as Frame;
    const global = (offset: number): number[] =>
      [0, 1, 2].map(
        (k) =>
          sign *
          ((local[offset] ?? 0) * (frame.axis[k] ?? 0) +
            (local[offset + 1] ?? 0) * (frame.axis1[k] ?? 0) +
            (local[offset + 2] ?? 0) * (frame.axis2[k] ?? 0)),
      );
    members.push({ entityId: element.entityId, force: global(0), moment: global(3) });
  }
  return members;
}

/** The node every part of the frame ends at: the only node id that appears in the elements of all `parts` entities. */
function sharedNode(data: Record<string, unknown>, parts: number): number {
  const elements = data['elements'] as ElementForces[];
  const owners = new Map<number, Set<string>>();
  for (const element of elements)
    for (const node of element.nodes) owners.set(node, (owners.get(node) ?? new Set<string>()).add(element.entityId));
  const found = [...owners].filter(([, set]) => set.size === parts).map(([node]) => node);
  expect(found).toHaveLength(1);
  return found[0] as number;
}

async function forcesOf(name: string, steps: Step[]): Promise<Record<string, unknown>> {
  const { session, analysisId } = await run(name, steps);
  const { code, json } = await session.cli('fea_beam_forces', `analysisId=${analysisId}`);
  expect(code, String(json['summary'])).toBe(0);
  const data = dataOf(json);
  expect(isRecord(data['extremes'])).toBe(true);
  return data;
}

/** Timoshenko rotational stiffness of a member of length `length` whose far end is clamped (the near end rotates, translation free). */
const stiffness = (section: Section, length: number): number => {
  const shear = (12 * E * section.inertia) / (K * G * section.area * length ** 2);
  return ((4 * E * section.inertia) / length) * ((1 + shear / 4) / (1 + shear));
};

describe.skipIf(READY)('section forces at a joint of members with different sections solved by CalculiX', () => {
  it('L-frame, column 20 x 40 and arm 20 x 20: column N = -P and M = P B, arm V = P, and the end forces and moments of the two members agree in global axes to 1e-4', async () => {
    const tipPoint = [10 + B, 20, H];
    const steps = plan(
      [bar('col', [20, 40, H], [0, 0, 0]), bar('arm', [B, 20, 20], [10, 10, H - 10])],
      [fix('col', [10, 20, 0]), load('arm', tipPoint, [0, 0, -P])],
    );
    const data = await forcesOf('mixed-forces-l', steps);
    const members = jointMembers(data, sharedNode(data, 2));
    expect(members).toHaveLength(2);
    const sum = (index: 'force' | 'moment'): number[] =>
      [0, 1, 2].map((k) => members.reduce((total, member) => total + (member[index][k] ?? 0), 0));
    report('L-frame joint force imbalance / P', 1 + Math.max(...sum('force').map((v) => Math.abs(v))) / P, 1);
    report('L-frame joint moment imbalance / PB', 1 + Math.max(...sum('moment').map((v) => Math.abs(v))) / (P * B), 1);
    sum('force').forEach((value) => expect(Math.abs(value) / P).toBeLessThan(1e-4));
    sum('moment').forEach((value) => expect(Math.abs(value) / (P * B)).toBeLessThan(1e-4));
    const column = members.find((member) => member.entityId.length > 0 && Math.abs(member.force[2] ?? 0) > P / 2) as JointMember;
    expect(Math.abs(Math.abs(column.force[2] ?? 0) - P) / P).toBeLessThan(2e-3);
    expect(Math.abs(Math.abs(column.moment[1] ?? 0) - P * B) / (P * B)).toBeLessThan(2e-3);
  }, 240_000);

  const jointCases: { label: string; column: Step; columnSection: Section; arm1: [number, number]; arm2: [number, number] }[] = [];
  const moment = 1e5;
  const joint = [0, 0, H];
  const lengths = { arm1: 300, arm2: 250 };
  const threeMembers = (column: Step, arm1: Step, arm2: Step): Step[] =>
    plan(
      [column, arm1, arm2],
      [
        fix('col', [0, 0, 0], 'fix col'),
        fix('arm1', [lengths.arm1, 0, H], 'fix arm1'),
        fix('arm2', [-lengths.arm2, 0, H], 'fix arm2'),
        load('col', joint, [0, moment, 0], 'moment'),
      ],
    );
  jointCases.push(
    {
      label: 'rect column 20 x 40, arms 20 x 20 (300) and 40 wide x 20 deep (250)',
      column: bar('col', [20, 40, H], [-10, -20, 0]),
      columnSection: { area: 800, inertia: (40 * 20 ** 3) / 12 },
      arm1: [20, 20],
      arm2: [40, 20],
    },
    {
      label: 'circ column d = 30, arms 20 wide x 40 deep (300) and 20 x 20 (250)',
      column: rod('col', 30, H, [0, 0, 1], [0, 0, H / 2]),
      columnSection: round(30),
      arm1: [20, 40],
      arm2: [20, 20],
    },
  );
  jointCases.forEach(({ label, column, columnSection, arm1, arm2 }, index) =>
    it(`joint of three members, an external moment of 1e5 N.mm about y on the joint (${label}): the member moments plus the load sum to zero (1e-4), the share of each member follows its stiffness within 1 % of the moment`, async () => {
      const section1 = { area: arm1[0] * arm1[1], inertia: (arm1[0] * arm1[1] ** 3) / 12 };
      const section2 = { area: arm2[0] * arm2[1], inertia: (arm2[0] * arm2[1] ** 3) / 12 };
      const steps = threeMembers(
        column,
        bar('arm1', [lengths.arm1, arm1[0], arm1[1]], [0, -arm1[0] / 2, H - arm1[1] / 2]),
        bar('arm2', [lengths.arm2, arm2[0], arm2[1]], [-lengths.arm2, -arm2[0] / 2, H - arm2[1] / 2]),
      );
      const data = await forcesOf(`mixed-forces-joint-${index}`, steps);
      const members = jointMembers(data, sharedNode(data, 3));
      expect(members).toHaveLength(3);
      const external = [0, moment, 0];
      for (let k = 0; k < 3; k++) {
        const total = members.reduce((sumOf, member) => sumOf + (member.moment[k] ?? 0), external[k] ?? 0);
        report(`joint moment balance k=${k}`, 1 + Math.abs(total) / moment, 1);
        expect(Math.abs(total) / moment).toBeLessThan(1e-4);
      }
      const forceSum = [0, 1, 2].map((k) => members.reduce((sumOf, member) => sumOf + (member.force[k] ?? 0), 0));
      forceSum.forEach((value) => expect(Math.abs(value) / (moment / H)).toBeLessThan(1e-3));
      const stiffnesses = new Map<string, number>([
        ['col', stiffness(columnSection, H)],
        ['arm1', stiffness(section1, lengths.arm1)],
        ['arm2', stiffness(section2, lengths.arm2)],
      ]);
      const total = [...stiffnesses.values()].reduce((a, b) => a + b, 0);
      const ids = (data['frames'] as Frame[]).map((frame) => frame.entityId);
      [...stiffnesses.keys()].forEach((name, order) => {
        const member = members.find((candidate) => candidate.entityId === ids[order]) as JointMember;
        const share = (stiffnesses.get(name) ?? 0) / total;
        const measured = Math.abs(member.moment[1] ?? 0) / moment;
        report(`joint share ${label} ${name}`, measured, share);
        expect(Math.abs(measured - share)).toBeLessThan(0.01);
      });
    }, 240_000),
  );
});
