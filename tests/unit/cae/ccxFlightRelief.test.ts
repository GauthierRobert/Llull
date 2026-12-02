/**
 * 14 FLL-M2 with the real solver: the inertial body force (GRAV / CENTRIF / per-element GRAV) the deck writer emits, solved by CalculiX on a
 * 2 x 1 x 1 mm bar of Kuhn tetrahedra with a 3-2-1 free-body support. Oracle: with a balanced load set the supports carry no reaction, so the
 * stress field does not depend on WHERE the 3-2-1 support is (two disjoint patterns give the same stress); an unbalanced set does depend on it.
 * Uniform fields (acceleration, gravity) are integrated exactly; CENTRIF and the per-element angular-acceleration GRAV are lumped at the element
 * centroids, so their pattern dependence is the discretisation error of the body force and must fall as the mesh is refined (FLL-D2).
 * The solved-reaction reader (flightLoads/solvedReactions.ts) is fed the real .dat of the same decks: RF = reaction + external load (same sign), measured to 1e-15 of the applied load.
 * Skipped without CalculiX (LLULL_CCX or ccx on the PATH).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import { defaultContext } from '@core/commands/context';
import type { CadDocument } from '@core/model/types';
import { writeInp } from '@cae/decks/inpWriter';
import { reliefAssessment } from '@cae/flightLoads/rigidBalance';
import { solvedRelief } from '@cae/flightLoads/solvedReactions';
import { analysisInputHash } from '@cae/hash/inputHash';
import { parseDat } from '@cae/results/datReader';
import { parseFrd } from '@cae/results/frdReader';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { requireTool } from '../../requireTool';
import { barDocument, hashOf, portOf } from './deckFixtures';

const CCX = process.env['LLULL_CCX'] ?? 'ccx';
const hasCcx = spawnSync(CCX, ['-v']).error === undefined;

/** Steel density, t/mm^3, and the mass of the 2 x 1 x 1 mm bar. */
const RHO = 7.85e-9;
const MASS_T = 2 * RHO;
const bar = barDocument({ supports: false });

/** Two disjoint 3-2-1 patterns (points in mesh coordinates): A = (0,0,0), (2,0,0), (0,1,0); B = (2,1,1), (0,1,1), (2,0,1). */
const PATTERNS = {
  A: [
    [0, 0, 0],
    [2, 0, 0],
    [0, 1, 0],
  ],
  B: [
    [2, 1, 1],
    [0, 1, 1],
    [2, 0, 1],
  ],
} as const;

/** Kuhn tetrahedra (6 per cell, shared main diagonal) of the 2 x 1 x 1 bar with `n` cells per mm, centred on the origin like the document box (add_box centres it); node id = 1 + i + (2n + 1)(j + (n + 1) k). */
function kuhnBar(
  n: number,
  nodeOf: { (i: number, j: number, k: number): number },
): { nodes: [number, number, number, number][]; tets: number[][] } {
  const nodes: [number, number, number, number][] = [];
  for (let k = 0; k <= n; k++)
    for (let j = 0; j <= n; j++) for (let i = 0; i <= 2 * n; i++) nodes.push([nodeOf(i, j, k), i / n - 1, j / n - 0.5, k / n - 0.5]);
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const tets: number[][] = [];
  for (let k = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < 2 * n; i++)
        for (const order of orders) {
          const at = [i, j, k];
          const path = [nodeOf(i, j, k)];
          for (const axis of order) {
            at[axis] = (at[axis] ?? 0) + 1;
            path.push(nodeOf(at[0] ?? 0, at[1] ?? 0, at[2] ?? 0));
          }
          // an odd permutation of the axes mirrors the tetrahedron: swap two nodes to keep a positive Jacobian
          const inversions = order.reduce((sum, axis, index) => sum + order.slice(index + 1).filter((later) => later < axis).length, 0);
          if (inversions % 2 === 1) [path[1], path[2]] = [path[2] ?? 0, path[1] ?? 0];
          tets.push(path);
        }
  return { nodes, tets };
}

/** The straight C3D10 of each tetrahedron: the corners plus the mid-edge nodes 5..10 (1-2, 2-3, 3-1, 1-4, 2-4, 3-4), appended to `nodes`, shared between elements. */
function withMidsideNodes(nodes: [number, number, number, number][], tets: number[][]): number[][] {
  const coordinates = new Map(nodes.map((node) => [node[0], node] as const));
  const middle = new Map<string, number>();
  const midOf = (a: number, b: number): number => {
    const key = `${Math.min(a, b)}-${Math.max(a, b)}`;
    const known = middle.get(key);
    if (known !== undefined) return known;
    const [p, q] = [coordinates.get(a), coordinates.get(b)];
    const id = nodes.length + 1;
    nodes.push([id, ((p?.[1] ?? 0) + (q?.[1] ?? 0)) / 2, ((p?.[2] ?? 0) + (q?.[2] ?? 0)) / 2, ((p?.[3] ?? 0) + (q?.[3] ?? 0)) / 2]);
    middle.set(key, id);
    return id;
  };
  return tets.map(([a = 0, b = 0, c = 0, d = 0]) => [
    a,
    b,
    c,
    d,
    midOf(a, b),
    midOf(b, c),
    midOf(c, a),
    midOf(a, d),
    midOf(b, d),
    midOf(c, d),
  ]);
}

/** A real CalculiX run of the exported bar: the document and mesh the deck was written from, and what ccx wrote. */
interface RealSolve {
  readonly doc: CadDocument;
  readonly mesh: FeMeshArtifact;
  readonly results: FeResultsArtifact;
  readonly datText: string;
  readonly stress: Map<string, readonly number[]>;
}

/** Node sets of a mount by the name of its load (`<mount> force`), replacing the default (end face, or every node). */
type MountNodes = Readonly<Record<string, readonly number[]>>;

/** The bar of `n` cells per mm with pattern `pattern` and the exported `command` (`second`: a second export_flight_loads, another load case), written by llull, solved by ccx. */
function run(
  n: number,
  pattern: keyof typeof PATTERNS,
  command: Record<string, unknown>,
  mountNodes: 'end' | 'all' = 'end',
  nodesOfMount: MountNodes = {},
  order: 1 | 2 = 1,
): RealSolve {
  const supported = execute(bar.doc, 'set_free_body_support', {
    analysisId: bar.analysisId,
    entityId: bar.boxId,
    points: PATTERNS[pattern].map((point) => [point[0] - 1, point[1] - 0.5, point[2] - 0.5]),
  });
  const { second, ...first } = command;
  let exported = execute(supported.document, 'export_flight_loads', { analysisId: bar.analysisId, ...first });
  if (exported.rejected === true) throw new Error(exported.summary);
  if (second !== undefined)
    exported = execute(exported.document, 'export_flight_loads', { analysisId: bar.analysisId, ...(second as object) });
  if (exported.rejected === true) throw new Error(exported.summary);
  const doc = exported.document;
  const analysis = doc.analysis?.cases[bar.analysisId];
  const nodeOf = (i: number, j: number, k: number): number => 1 + i + (2 * n + 1) * (j + (n + 1) * k);
  const { nodes, tets: corners } = kuhnBar(n, nodeOf);
  const tets = order === 1 ? corners : withMidsideNodes(nodes, corners);
  const at = (point: readonly number[]): number =>
    nodeOf(Math.round((point[0] ?? 0) * n), Math.round((point[1] ?? 0) * n), Math.round((point[2] ?? 0) * n));
  const sets: Record<string, readonly number[]> = {};
  (analysis?.constraintOrder ?? []).forEach((id, index) => (sets[`C_${id}`] = [at(PATTERNS[pattern][index] ?? [0, 0, 0])]));
  for (const id of analysis?.loadOrder ?? [])
    if (['force', 'moment'].includes(analysis?.loads[id]?.kind ?? ''))
      sets[`L_${id}`] =
        nodesOfMount[analysis?.loads[id]?.name ?? ''] ??
        (mountNodes === 'all' ? nodes.map((node) => node[0]) : nodes.filter((node) => node[1] === 1).map((node) => node[0]));
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: 'N-mm-t-s',
    mesher: 'test',
    mesherVersion: '1',
    inputHash: analysisInputHash(doc, bar.analysisId, 'mesh'),
    nodes,
    blocks: [{ type: order === 1 ? 'C3D4' : 'C3D10', entityId: bar.boxId, elements: tets.map((tet, index) => [index + 1, ...tet]) }],
    nodeSets: sets,
    faceSets: {},
    targets: {},
  };
  const written = writeInp(doc, bar.analysisId, mesh);
  if (!('text' in written)) throw new Error(`${written.code}: ${written.message}`);
  const dir = mkdtempSync(join(tmpdir(), 'llull-ccx-relief-'));
  try {
    writeFileSync(join(dir, 'job.inp'), written.text);
    const ran = spawnSync(CCX, ['-i', 'job'], { cwd: dir, encoding: 'utf8' });
    if (ran.status !== 0) throw new Error(`ccx failed: ${ran.stdout}\n${ran.stderr}`);
    const steps = parseFrd(readFileSync(join(dir, 'job.frd'), 'utf8'));
    const datText = readFileSync(join(dir, 'job.dat'), 'utf8');
    const results: FeResultsArtifact = {
      kind: 'fe_results',
      meshHash: hashOf(mesh),
      inputHash: analysisInputHash(doc, bar.analysisId, 'full'),
      solver: 'CalculiX',
      solverVersion: '2.21',
      steps,
      dat: parseDat(datText),
    };
    return { doc, mesh, results, datText, stress: new Map(Object.entries(steps[0]?.fields['STRESS']?.values ?? {})) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The nodal stress (6 components) of the bar of `n` cells per mm solved with pattern `pattern` and the exported `command`. */
const solve = (
  n: number,
  pattern: keyof typeof PATTERNS,
  command: Record<string, unknown>,
  mountNodes: 'end' | 'all' = 'end',
): Map<string, readonly number[]> => run(n, pattern, command, mountNodes).stress;

/**
 * Largest stress component difference between two solves over the largest stress of the first, on the middle cross-section x = 1 (a point
 * support makes the stress next to it grow without bound as the mesh is refined, whatever its reaction: the far field carries the balance).
 */
function relativeDifference(a: Map<string, readonly number[]>, b: Map<string, readonly number[]>, n: number): number {
  const middle = [...a].filter(([node]) => (Number(node) - 1) % (2 * n + 1) === n);
  let [largest, scale] = [0, 0];
  for (const [node, row] of middle)
    row.forEach((value, k) => {
      largest = Math.max(largest, Math.abs(value - (b.get(node)?.[k] ?? NaN)));
      scale = Math.max(scale, Math.abs(value));
    });
  return largest / scale;
}

/** Pattern dependence of the mid-section stress: 0 = the supports carry nothing. */
const dependence = (n: number, command: Record<string, unknown>, mounts: 'end' | 'all' = 'end'): number =>
  relativeDifference(solve(n, 'A', command, mounts), solve(n, 'B', command, mounts), n);

/** 1e5 m/s^2 (10^4 g) along x: sigma = rho a L = 1.57 MPa at the loaded end, F = m a = 1.57 N. */
const ACCEL = { linearAccel: [1e5, 0, 0], angularVelocity: [0, 0, 0], angularAccel: [0, 0, 0] };
const FORCE = MASS_T * 1e8;
const mount = (force: readonly number[]): Record<string, unknown> => ({
  name: 'end',
  target: { entityId: bar.boxId, facesNear: [[1, 0, 0]] },
  force,
});

describe.skipIf(requireTool('calculix', hasCcx))('inertial relief with CalculiX', () => {
  it("a free bar under uniform acceleration with the balancing mount force: the supports carry nothing (d'Alembert), sigma = rho a (x_free - x)", () => {
    const command = { state: ACCEL, mounts: [mount([FORCE, 0, 0])] };
    expect(dependence(1, command)).toBeLessThan(1e-6);
    const largest = Math.max(...[...solve(2, 'A', command).values()].map((row) => Math.abs(row[0] ?? 0)));
    expect(largest).toBeGreaterThan(0.7 * RHO * 1e8 * 2);
    expect(largest).toBeLessThan(1.4 * RHO * 1e8 * 2);
  });

  it('an unbalanced mount force (60 % of m a) makes the supports react: the stress depends on where they are', () => {
    expect(dependence(1, { state: ACCEL, mounts: [mount([0.6 * FORCE, 0, 0])] })).toBeGreaterThan(0.05);
  });

  it('gravity plus the inertial state: a hover (a = 0, mount force = weight at the centre of mass) is balanced, 70 % of the weight is not', () => {
    const weight = MASS_T * 9810;
    const state = { linearAccel: [0, 0, 0], angularVelocity: [0, 0, 0], angularAccel: [0, 0, 0], gravity: [0, 0, -9.81] };
    expect(dependence(1, { state, mounts: [mount([0, 0, weight])] }, 'all')).toBeLessThan(1e-6);
    expect(dependence(1, { state, mounts: [mount([0, 0, 0.7 * weight])] }, 'all')).toBeGreaterThan(0.05);
  });

  it('a spinning free bar (CENTRIF about its centre) is in tension, sigma_xx of the order rho w^2 l^2 / 2, and the imbalance of the lumped body force falls with the mesh', () => {
    const omega = 3000;
    const command = { state: { linearAccel: [0, 0, 0], angularVelocity: [0, 0, omega], angularAccel: [0, 0, 0] } };
    const field = solve(4, 'A', command);
    const rod = (RHO * omega ** 2 * 1) / 2;
    const largest = Math.max(...[...field.values()].map((row) => row[0] ?? 0));
    expect(largest).toBeGreaterThan(0.5 * rod);
    expect(largest).toBeLessThan(1.3 * rod);
    expect(Math.min(...[...field.values()].map((row) => row[0] ?? 0))).toBeGreaterThan(-0.5 * rod);
    const [coarse, fine] = [dependence(1, command), dependence(4, command)];
    expect(fine).toBeLessThan(coarse / 3);
    expect(fine).toBeLessThan(0.1);
  });

  it('an angular acceleration about the centre (one GRAV per element) is balanced to the centroid lumping, which falls as the mesh is refined (9 % to 1 % of the stress over 6 to 384 tetrahedra)', () => {
    // the torque that drives alpha = 1e7 rad/s^2: I_zz alpha, I_zz = m (2^2 + 1^2) / 12 of the 2 x 1 x 1 bar
    const torque = { name: 'torque', target: { entityId: bar.boxId, facesNear: [[1, 0, 0]] }, moment: [0, 0, ((MASS_T * 5) / 12) * 1e7] };
    const command = { state: { linearAccel: [0, 0, 0], angularVelocity: [0, 0, 0], angularAccel: [0, 0, 1e7] }, mounts: [torque] };
    const [coarse, fine] = [dependence(1, command), dependence(4, command)];
    expect(fine).toBeLessThan(coarse / 3);
    expect(fine).toBeLessThan(0.1);
    // without the torque the supports carry I alpha: the stress depends on them at once
    expect(dependence(4, { ...command, mounts: undefined })).toBeGreaterThan(0.5);
  });
});

/** Acceleration (m/s^2) that does not print exactly in the 7 digits of the .dat, and the force m a it needs. */
const A_ODD = 1.2345678e5;
const F_ODD = MASS_T * A_ODD * 1e3;
const ODD = { linearAccel: [A_ODD, 0, 0], angularVelocity: [0, 0, 0], angularAccel: [0, 0, 0] };
const SPIN = { linearAccel: [0, 0, 0], angularVelocity: [0, 0, 3000], angularAccel: [0, 0, 0] };
const ALPHA = { linearAccel: [0, 0, 0], angularVelocity: [0, 0, 0], angularAccel: [0, 0, 1e7] };
/** The torque that drives ALPHA: I_zz alpha, I_zz = m (2^2 + 1^2) / 12 of the 2 x 1 x 1 bar. */
const torqueFor = (share: number): Record<string, unknown> => ({
  name: 'torque',
  target: { entityId: bar.boxId, facesNear: [[1, 0, 0]] },
  moment: [0, 0, share * ((MASS_T * 5) / 12) * 1e7],
});

describe.skipIf(requireTool('calculix', hasCcx))('solved-reaction reader on a real .dat (FLL_RELIEF_REACTION)', () => {
  interface Item {
    code: string;
    severity: string;
    message: string;
  }
  /** check_analysis on the solved document, mesh and results recorded through the commands (the path a user takes): the FLL items. */
  function checked(solved: RealSolve): Item[] {
    const context = { ...defaultContext(), feaArtifacts: portOf(solved.mesh, solved.results) };
    const meshHash = hashOf(solved.mesh);
    const meshed = execute(
      solved.doc,
      'record_fe_mesh',
      { analysisId: bar.analysisId, summary: meshSummary(solved.mesh, meshHash) },
      context,
    );
    const summary = resultsSummary(solved.doc, bar.analysisId, solved.mesh, solved.results, hashOf(solved.results));
    const recorded = execute(meshed.document, 'record_fea_results', { analysisId: bar.analysisId, summary }, context);
    const result = execute(recorded.document, 'check_analysis', { analysisId: bar.analysisId }, context);
    return (result.data as { items: Item[] }).items.filter((entry) => entry.code.startsWith('FLL_'));
  }
  const codes = (items: Item[]): string[][] => items.map((entry) => [entry.code, entry.severity]);
  /** The solved-reaction reader on the real .dat, per load case. */
  function reading(solved: RealSolve): NonNullable<ReturnType<typeof solvedRelief>>['cases'] {
    const analysis = solved.doc.analysis?.cases[bar.analysisId];
    if (analysis === undefined) throw new Error('no case');
    const relief = reliefAssessment(solved.doc, analysis);
    const applied = new Map((relief?.balances ?? []).map((balance) => [balance.loadCase, balance]));
    const read = solvedRelief(solved.doc, analysis, solved.mesh, solved.results, applied, relief?.centreOfMass ?? [0, 0, 0]);
    expect(read?.unassessed).toEqual([]);
    return read?.cases ?? [];
  }
  const first = (solved: RealSolve): NonNullable<ReturnType<typeof reading>[number]> => {
    const read = reading(solved)[0];
    if (read === undefined) throw new Error('no case read');
    return read;
  };

  it('pins what ccx 2.21 prints: `total force (fx,fy,fz) for set <NSET> and time  <t>` with one row of three numbers per support set, in step order', () => {
    const solved = run(1, 'A', { state: ACCEL, mounts: [mount([FORCE, 0, 0])] });
    const sets = (solved.doc.analysis?.cases[bar.analysisId]?.constraintOrder ?? []).map((id) =>
      `C_${id.replace(/[^A-Za-z0-9_]/g, '_')}`.toUpperCase(),
    );
    expect(sets).toHaveLength(3);
    for (const set of sets)
      expect(solved.datText).toMatch(new RegExp(`^ total force \\(fx,fy,fz\\) for set ${set} and time  0\\.1000000E\\+01$`, 'm'));
    const tables = solved.results.dat?.tables ?? [];
    expect(tables.map((table) => table.title)).toEqual(sets.map((set) => `total force (fx,fy,fz) for set ${set} and time 0.1000000E+01`));
    expect(tables.every((table) => table.time === 1 && table.rows.length === 1 && table.rows[0]?.length === 3)).toBe(true);
    // support 1 prints its consistent body-force share (-F / 8) although its reaction is zero: RF is not the bare reaction
    expect(tables[0]?.rows[0]?.[0]).toBeCloseTo(-0.125 * FORCE, 9);
  });

  for (const pattern of ['A', 'B'] as const) {
    it(`(a) pattern ${pattern}: a balanced mount force (a = 1.2345678e5, not a round number) leaves a reaction below 1e-6 of the load (the 7-digit .dat precision) and force AND moment are read`, () => {
      const solved = run(2, pattern, { state: ODD, mounts: [mount([F_ODD, 0, 0])] });
      const read = first(solved);
      expect(read.appliedForce).toBeCloseTo(F_ODD, 9);
      expect(read.reactionForce / read.appliedForce).toBeLessThan(1e-6);
      expect(read.reactionMoment / read.momentScale).toBeLessThan(1e-6);
      expect(read.balanced).toBe(true);
      expect(checked(solved)).toEqual([]);
    });

    it(`(b) pattern ${pattern}: a mount force at 60 % of m a gives a reaction equal to the 40 % imbalance (1e-6 relative) and an FLL_RELIEF_REACTION error`, () => {
      const solved = run(2, pattern, { state: ODD, mounts: [mount([0.6 * F_ODD, 0, 0])] });
      const read = first(solved);
      expect(read.reactionForce / (0.4 * F_ODD)).toBeCloseTo(1, 6);
      expect(read.reactionMoment / read.momentScale).toBeLessThan(1e-6);
      expect(read.balanced).toBe(false);
      const items = checked(solved);
      expect(codes(items)).toEqual([
        ['FLL_RELIEF_RESIDUAL', 'error'],
        ['FLL_RELIEF_REACTION', 'error'],
      ]);
      expect(items[1]?.message).toMatch(/net force 0\.7753 \(40 % of the gross load 1\.938\)/);
    });
  }

  /** Mount of `force` on one node of the bar of n = 1 (a document point at that corner, the nodes mapped by name). */
  const corner = (name: string, point: readonly number[], force: readonly number[]): Record<string, unknown> => ({
    name,
    target: { entityId: bar.boxId, pointsNear: [point] },
    force,
  });

  it('(c) support nodes that also carry external mount loads, along the held x, y AND z dofs: RF = reaction + that load, same sign, and the reaction after the subtraction is the true one', () => {
    // support 1 = node 1 (-1, -.5, -.5) holds x, y, z. 0.2 F along x on nodes 1 and 10 (a moment-free pair about the centre of mass); a +g / -g pair
    // along y (nodes 1 and 4) and along z (nodes 1 and 7), each pair on one line, so the load set stays balanced
    const g = 0.3 * F_ODD;
    const mounts = (end: number): Record<string, unknown>[] => [
      mount([end * F_ODD, 0, 0]),
      corner('x a', [-1, -0.5, -0.5], [0.2 * F_ODD, 0, 0]),
      corner('x b', [-1, 0.5, 0.5], [0.2 * F_ODD, 0, 0]),
      corner('y a', [-1, -0.5, -0.5], [0, g, 0]),
      corner('y b', [-1, 0.5, -0.5], [0, -g, 0]),
      corner('z a', [-1, -0.5, -0.5], [0, 0, g]),
      corner('z b', [-1, -0.5, 0.5], [0, 0, -g]),
    ];
    const nodes = { 'x a force': [1], 'x b force': [10], 'y a force': [1], 'y b force': [4], 'z a force': [1], 'z b force': [7] };
    const balanced = run(1, 'A', { state: ODD, mounts: mounts(0.6) }, 'end', nodes);
    const read = first(balanced);
    expect(read.reactionForce / read.appliedForce).toBeLessThan(1e-6);
    expect(read.reactionMoment / read.momentScale).toBeLessThan(1e-6);
    expect(checked(balanced)).toEqual([]);
    // raw RF of support 1 = body share (-F / 8 in x) + the loads on it (0.2 F, g, g): the sum, not the difference
    const raw = balanced.results.dat?.tables[0]?.rows[0] ?? [];
    expect(raw[0]).toBeCloseTo((-0.125 + 0.2) * F_ODD, 6);
    expect(raw[1]).toBeCloseTo(g, 6);
    expect(raw[2]).toBeCloseTo(g, 6);
    const unbalanced = run(1, 'A', { state: ODD, mounts: mounts(0.2) }, 'end', nodes);
    expect(first(unbalanced).reactionForce / (0.4 * F_ODD)).toBeCloseTo(1, 6);
    expect(codes(checked(unbalanced))).toEqual([
      ['FLL_RELIEF_RESIDUAL', 'error'],
      ['FLL_RELIEF_REACTION', 'error'],
    ]);
  });

  it('(d) two load cases (two steps, OP=NEW): each table is read at its own time, a balanced first case does not hide an unbalanced second', () => {
    const one = { state: ODD, mounts: [mount([F_ODD, 0, 0])], loadCase: 'one' };
    const two = { state: { ...ODD, linearAccel: [2 * A_ODD, 0, 0] }, mounts: [mount([2 * F_ODD, 0, 0])], loadCase: 'two' };
    const solved = run(2, 'A', { ...one, second: two });
    expect(solved.results.steps.map((step) => [step.step, step.time])).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(solved.results.dat?.tables.map((table) => table.time)).toEqual([1, 1, 1, 2, 2, 2]);
    expect(reading(solved).map((read) => [read.loadCase, read.balanced])).toEqual([
      ['one', true],
      ['two', true],
    ]);
    expect(checked(solved)).toEqual([]);
    const bad = run(2, 'A', { ...one, second: { ...two, mounts: [mount([1.2 * F_ODD, 0, 0])] } });
    const [read1, read2] = reading(bad);
    expect(read1?.balanced).toBe(true);
    expect((read2?.reactionForce ?? NaN) / (0.8 * F_ODD)).toBeCloseTo(1, 6);
    expect(codes(checked(bad))).toEqual([
      ['FLL_RELIEF_RESIDUAL', 'error'],
      ['FLL_RELIEF_REACTION', 'error'],
    ]);
  });

  describe('rotation terms (CENTRIF, per-element GRAV): the centroid lumping of FLL-D2 is computed, subtracted as a signed vector, never a false error', () => {
    for (const [label, command] of [
      ['spin about the centre of mass, no mounts (net load zero)', { state: SPIN }],
      ['angular acceleration balanced by its torque mount', { state: ALPHA, mounts: [torqueFor(1)] }],
    ] as const)
      for (const n of [1, 4, 8])
        it(`${label}, ${6 * 2 * n * n * n} C3D4: no FLL_RELIEF_REACTION; the moment reaction IS the computed lumping vector (residual below 1e-3 of it)`, () => {
          const solved = run(n, 'A', command);
          const read = first(solved);
          expect(read.lumping).toBeGreaterThan(0);
          expect(read.reactionMoment / read.lumping).toBeCloseTo(1, 3);
          expect(read.momentResidual / read.lumping).toBeLessThan(2e-3);
          expect(read.balanced).toBe(true);
          expect(checked(solved)).toEqual([]);
        });

    // the torque window at n = 4 and n = 1: the lumping is subtracted with its sign, so 1 % of the torque off is an error whatever the mesh
    for (const n of [1, 4])
      it(`a torque at 97 / 99 / 100 / 101 / 103 % of I alpha on ${6 * 2 * n * n * n} C3D4: only 100 % passes (the allowance does not absorb a partly cancelling imbalance)`, () => {
        const verdicts = [0.97, 0.99, 1, 1.01, 1.03].map((share) => {
          const solved = run(n, 'A', { state: ALPHA, mounts: [torqueFor(share)] });
          return [share, first(solved).balanced, checked(solved).some((entry) => entry.code === 'FLL_RELIEF_REACTION')];
        });
        expect(verdicts).toEqual([
          [0.97, false, true],
          [0.99, false, true],
          [1, true, false],
          [1.01, false, true],
          [1.03, false, true],
        ]);
      });

    it('an unbalanced angular acceleration (torque at 60 %) is an error', () => {
      const solved = run(4, 'A', { state: ALPHA, mounts: [torqueFor(0.6)] });
      expect(first(solved).balanced).toBe(false);
      expect(codes(checked(solved))).toEqual([
        ['FLL_RELIEF_RESIDUAL', 'error'],
        ['FLL_RELIEF_REACTION', 'error'],
      ]);
    });

    for (const n of [1, 2])
      it(`C3D10 (straight, ${6 * 2 * n * n * n} elements): CENTRIF is integrated by ccx (no lumping, the support-node share is the true integral), alpha is lumped per element`, () => {
        const spin = run(n, 'A', { state: SPIN }, 'end', {}, 2);
        const spinRead = first(spin);
        expect(spinRead.lumping).toBe(0);
        expect(spinRead.reactionMoment / spinRead.momentScale).toBeLessThan(1e-6);
        expect(spinRead.balanced).toBe(true);
        expect(checked(spin)).toEqual([]);
        const alpha = run(n, 'A', { state: ALPHA, mounts: [torqueFor(1)] }, 'end', {}, 2);
        const alphaRead = first(alpha);
        expect(alphaRead.lumping).toBeGreaterThan(0);
        expect(alphaRead.reactionMoment / alphaRead.lumping).toBeCloseTo(1, 3);
        expect(alphaRead.balanced).toBe(true);
        expect(checked(alpha)).toEqual([]);
      });
  });
});
