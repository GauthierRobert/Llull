/** BDF boundary conditions (SPC1 / SPCD) and loads (FORCE, MOMENT + RBE3, PLOAD4, GRAV) of one analysis. */

import type { FeaConstraint, FeaLoad } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import type { DeckContext, DeckRefusal } from '../context';
import { beamLineWeights, beamNodeLengths } from '../../beam/lineLoad';
import { consistentWeights, momentForces, remoteForceForces } from '../loadDistribution';
import { targetKind } from '../../shell/shellDeck';
import { planeAxis } from '../mechanical';
import { cardLines } from './fields';
import { failed, integer, real, refusal, type Rounding } from './model';
import { appendAll } from '@lib/appendAll';

const DOF_COMPONENT = { ux: 1, uy: 2, uz: 3, rx: 4, ry: 5, rz: 6 } as const;
const SHELL_CARDS: ReadonlySet<string> = new Set(['S3', 'S4', 'S6', 'S8']);
/** Corner positions (0-based) of the tetrahedron faces in CalculiX numbering and the corner NOT on each face (PLOAD4 `G4` of a CTETRA). */
const TET_FACES: readonly (readonly [number, number])[] = [
  [0, 3],
  [0, 2],
  [1, 0],
  [2, 1],
];

const nodesOf = (ctx: DeckContext, key: string): readonly number[] =>
  Object.hasOwn(ctx.mesh.nodeSets, key) ? (ctx.mesh.nodeSets[key] ?? []) : [];

/** Components (1-6) a constraint removes: `[component, value]` pairs, value in analysis length units (rotations unscaled). */
function constraintComponents(
  ctx: DeckContext,
  constraint: FeaConstraint,
  nodes: readonly number[],
  shells: boolean,
): [number, number][] | DeckRefusal {
  if (constraint.kind === 'fixed') return (shells ? [1, 2, 3, 4, 5, 6] : [1, 2, 3]).map((component) => [component, 0]);
  if (constraint.kind === 'pinned') return [1, 2, 3].map((component) => [component, 0]);
  if (constraint.kind === 'symmetry' && targetKind(ctx, constraint.target.entityId) === 'beam')
    return refusal(
      'FEA_CONSTRAINT_INVALID',
      `symmetry constraint '${constraint.id}' is not built for beam parts: use fixed, pinned or displacement dofs`,
      [constraint.id],
    );
  if (constraint.kind === 'symmetry') {
    const axis = planeAxis(ctx, nodes);
    return axis === null
      ? refusal('FEA_CONSTRAINT_INVALID', `symmetry constraint '${constraint.id}' is not an axis-aligned plane in the mesh`, [
          constraint.id,
        ])
      : [[axis + 1, 0], ...(shells ? [0, 1, 2].filter((other) => other !== axis).map((other): [number, number] => [other + 4, 0]) : [])];
  }
  const out: [number, number][] = [];
  for (const [dof, value] of Object.entries(constraint.dofs ?? {})) {
    const component = DOF_COMPONENT[dof as keyof typeof DOF_COMPONENT];
    if (component === undefined || (component > 3 && !shells))
      return refusal('FEA_CONSTRAINT_INVALID', `constraint '${constraint.id}': solid elements have no rotational dof '${dof}'`, [
        constraint.id,
      ]);
    out.push([component, component > 3 ? value : value * ctx.lengthToAnalysis]);
  }
  return out;
}

/**
 * `SPC1 sid components grids...` for every constraint (zero components of one constraint in one card) and the enforced displacements as
 * `SPCD loadSid grid component value` rows (selected by `LOAD` in each subcase, together with the SPC1 that holds the dof).
 * @failure target without nodes -> FEA_TARGET_UNRESOLVED; rotational dof on solids / non-axis symmetry plane -> FEA_CONSTRAINT_INVALID
 */
export function constraintCards(
  ctx: DeckContext,
  sid: number,
  shells: boolean,
): { readonly spc: string[]; readonly enforced: readonly (readonly [node: number, component: number, value: number])[] } | DeckRefusal {
  const spc: string[] = [];
  const enforced: [number, number, number][] = [];
  for (const id of ctx.analysis.constraintOrder) {
    const constraint = ctx.analysis.constraints[id];
    if (constraint === undefined) continue;
    const nodes = nodesOf(ctx, `C_${id}`);
    if (nodes.length === 0)
      return refusal('FEA_TARGET_UNRESOLVED', `constraint '${id}' (${constraint.name}) has no nodes in the mesh`, [id]);
    const components = constraintComponents(ctx, constraint, nodes, shells);
    if (!Array.isArray(components)) return components as DeckRefusal;
    const zero = components.filter(([, value]) => value === 0).map(([component]) => component);
    const moving = components.filter(([, value]) => value !== 0);
    const groups: [string, readonly number[]][] = [];
    if (zero.length > 0) groups.push([zero.join(''), nodes]);
    for (const [component] of moving) groups.push([String(component), nodes]);
    for (const [text, group] of groups) appendAll(spc, cardLines('SPC1', [String(sid), text, ...group.map(String)]));
    for (const [component, value] of moving) for (const node of nodes) enforced.push([node, component, value]);
  }
  return { spc, enforced };
}

/** Accumulate `vector` at `node` in `into`. */
function add(into: Map<number, Vec3>, node: number, vector: Vec3): void {
  const previous = into.get(node) ?? [0, 0, 0];
  into.set(node, [previous[0] + vector[0], previous[1] + vector[1], previous[2] + vector[2]]);
}

const unit = (vector: Vec3): { readonly magnitude: number; readonly direction: Vec3 } => {
  const magnitude = Math.hypot(vector[0], vector[1], vector[2]);
  return { magnitude, direction: magnitude === 0 ? [0, 0, 0] : [vector[0] / magnitude, vector[1] / magnitude, vector[2] / magnitude] };
};

export interface LoadCards {
  /** Entries selected by `LOAD = sid` (FORCE, MOMENT, PLOAD4, GRAV, SPCD). */
  readonly loads: string[];
  /** Reference GRIDs and RBE3 elements of the moments (model level, no stiffness). */
  readonly rigid: string[];
  readonly comments: string[];
}

/** Next free id of each kind for the reference grids and the RBE3 elements of moments. */
export interface FreeIds {
  nextGrid: number;
  nextElement: number;
}

interface MomentLoad {
  readonly id: string;
  readonly load: FeaLoad;
  readonly vector: Vec3;
  readonly nodes: readonly number[];
  /** MOMENT (a moment about the reference grid) or FORCE (a remote force acting at it). */
  readonly card: 'MOMENT' | 'FORCE';
}

/** One moment or remote force: a reference GRID held to the target nodes by an RBE3 (into `out.rigid`) and its MOMENT / FORCE card (into `out.loads`); the refusal or null. */
function momentCards(
  ctx: DeckContext,
  moment: MomentLoad,
  deck: { position: ReadonlyMap<number, Vec3>; ids: FreeIds; out: LoadCards; sidText: string; track: Rounding },
): DeckRefusal | null {
  const { id, load, vector, nodes, card } = moment;
  const { position, ids, out, sidText, track } = deck;
  const label = card === 'MOMENT' ? 'moment' : 'remote force';
  if (card === 'MOMENT' && nodes.length < 3)
    return refusal('FEA_LOAD_INVALID', `moment '${id}' (${load.name}) needs at least 3 non-collinear target nodes for its RBE3`, [id]);
  const scale = ctx.lengthToAnalysis;
  const point: Vec3 | null =
    load.referencePoint === undefined
      ? null
      : [load.referencePoint[0] * scale, load.referencePoint[1] * scale, load.referencePoint[2] * scale];
  const carried =
    card === 'FORCE' && point !== null ? remoteForceForces(ctx.mesh, nodes, vector, point) : momentForces(ctx.mesh, nodes, vector);
  if ('refusal' in carried)
    return refusal('FEA_LOAD_INVALID', `${label} '${id}' (${load.name}) cannot be held by an RBE3: ${carried.refusal}`, [id]);
  const centre: Vec3 =
    point !== null
      ? point
      : nodes.reduce<Vec3>(
          (sum, node) => {
            const at = position.get(node) ?? [0, 0, 0];
            return [sum[0] + at[0] / nodes.length, sum[1] + at[1] / nodes.length, sum[2] + at[2] / nodes.length];
          },
          [0, 0, 0],
        );
  const grid = ids.nextGrid++;
  const element = ids.nextElement++;
  const text = [
    integer(grid, 'reference grid id'),
    '',
    real(centre[0], 'reference x', track),
    real(centre[1], 'reference y', track),
    real(centre[2], 'reference z', track),
  ];
  const rbe = [integer(element, 'RBE3 element id'), '', String(grid), '123456', '1.', '123', ...nodes.map(String)];
  const bad = [...text, rbe[0] ?? ''].find((field) => typeof field !== 'string');
  if (bad !== undefined) return bad as unknown as DeckRefusal;
  appendAll(out.rigid, [...cardLines('GRID', text as string[]), ...cardLines('RBE3', rbe as string[])]);
  const { magnitude, direction } = unit(vector);
  const fields = [
    sidText,
    String(grid),
    '',
    real(magnitude, label, track),
    ...direction.map((component) => real(component, `${label} direction`, track)),
  ];
  const badField = fields.find(failed);
  if (badField !== undefined) return badField as DeckRefusal;
  appendAll(out.loads, cardLines(card, fields as string[]));
  out.comments.push(`$ llull: ${label} '${id}' on reference grid ${grid} (RBE3 ${element} over ${nodes.length} nodes)`);
  return null;
}

/**
 * Nodal force vectors of a force on a beam part, or of a per-length line load: `vector` x tributary length of every node of the part (`per_length`), else the consistent
 * shares of a long edge / equal split over the target nodes (`beamLineWeights`), as the INP writer does.
 * @failure a per-length load on a non-beam part -> FEA_LOAD_INVALID; a remote force on a beam -> FEA_LOAD_INVALID; no beam elements of the part -> FEA_TARGET_UNRESOLVED
 */
function beamForces(ctx: DeckContext, id: string, load: FeaLoad, nodes: readonly number[]): [number, Vec3][] | DeckRefusal {
  const vector = load.vector ?? [0, 0, 0];
  const entityId = load.target?.entityId ?? '';
  const onBeam = targetKind(ctx, entityId) === 'beam';
  if (load.distribution === 'per_length') {
    if (!onBeam)
      return refusal(
        'FEA_LOAD_INVALID',
        `force '${id}' (${load.name}): a per-length line load is only built for beam parts, '${entityId}' is not one`,
        [id],
      );
    const lengths = beamNodeLengths(ctx.mesh, entityId);
    if (lengths === null)
      return refusal('FEA_TARGET_UNRESOLVED', `force '${id}' (${load.name}): the mesh has no beam elements of '${entityId}'`, [id]);
    return [...lengths].map(([node, length]) => [node, [vector[0] * length, vector[1] * length, vector[2] * length]]);
  }
  if (load.referencePoint !== undefined)
    return refusal(
      'FEA_LOAD_INVALID',
      `force '${id}' (${load.name}): a remote force (referencePoint) is not built for beam parts: move the force to the end node`,
      [id],
    );
  const weights = load.distribution === 'per_node' ? null : beamLineWeights(ctx.mesh, nodes);
  return nodes.flatMap((node) => {
    const share = load.distribution === 'per_node' ? 1 : weights === null ? 1 / nodes.length : weights.get(node);
    return share === undefined ? [] : [[node, [vector[0] * share, vector[1] * share, vector[2] * share]] as [number, Vec3]];
  });
}

/** `MOMENT` cards of a moment on a beam part: its nodes carry rotations, so the moment acts on them directly, split like the INP writer's dofs 4-6 loads (no RBE3). */
function beamMoments(ctx: DeckContext, load: FeaLoad, nodes: readonly number[], sidText: string, track: Rounding): string[] | DeckRefusal {
  const weights = beamLineWeights(ctx.mesh, nodes);
  const lines: string[] = [];
  for (const node of nodes) {
    const share = weights === null ? 1 / nodes.length : weights.get(node);
    const vector = load.vector;
    if (share === undefined || vector === undefined) continue;
    const { magnitude, direction } = unit([vector[0] * share, vector[1] * share, vector[2] * share]);
    if (magnitude === 0) continue;
    const fields = [
      sidText,
      String(node),
      '',
      real(magnitude, 'moment', track),
      ...direction.map((component) => real(component, 'moment direction', track)),
    ];
    const bad = fields.find(failed);
    if (bad !== undefined) return bad as DeckRefusal;
    appendAll(lines, cardLines('MOMENT', fields as string[]));
  }
  return lines;
}

type ElementTable = ReadonlyMap<number, { readonly type: string; readonly nodes: readonly number[] }>;

/** PLOAD4 cards of a pressure load (shell faces and tetrahedron faces); the refusal or null. */
function pressureCards(
  ctx: DeckContext,
  pressure: { readonly id: string; readonly load: FeaLoad; readonly magnitude: number; readonly key: string },
  deck: { elements: ElementTable; out: LoadCards; sidText: string; track: Rounding },
): DeckRefusal | null {
  const { id, load, magnitude, key } = pressure;
  const { elements, out, sidText, track } = deck;
  const faces = ctx.faces(key);
  if (faces.length === 0) return refusal('FEA_TARGET_UNRESOLVED', `pressure '${id}' (${load.name}) has no faces in the mesh`, [id]);
  for (const [elementId, label] of faces) {
    const element = elements.get(elementId);
    if (element !== undefined && SHELL_CARDS.has(element.type)) {
      // PLOAD4 on a shell acts along the element normal: the mesher's face 1 (loaded from the top side) pushes along -normal.
      const value = real(label === 2 ? magnitude : -magnitude, 'pressure', track);
      if (failed(value)) return value;
      appendAll(out.loads, cardLines('PLOAD4', [sidText, String(elementId), value]));
      continue;
    }
    const corners = TET_FACES[label - 1];
    if (element === undefined || (element.type !== 'C3D4' && element.type !== 'C3D10') || corners === undefined)
      return refusal('FEA_LOAD_INVALID', `pressure '${id}': face ${label} of element ${elementId} is not a tetrahedron face`, [id]);
    const fields = [
      sidText,
      String(elementId),
      real(magnitude, 'pressure', track),
      '',
      '',
      '',
      String(element.nodes[corners[0]] ?? 0),
      String(element.nodes[corners[1]] ?? 0),
    ];
    const badField = fields.find(failed);
    if (badField !== undefined) return badField as DeckRefusal;
    appendAll(out.loads, cardLines('PLOAD4', fields as string[]));
  }
  return null;
}

/**
 * Loads of one load case under `sid`: forces split like the INP writer (area-consistent over faces, else equal over the target nodes, or `per_node`),
 * pressure as PLOAD4 (+ into the material, the Nastran solid convention), gravity as one GRAV, and each moment as a MOMENT on a reference GRID held to
 * the target nodes by an RBE3 (at `referencePoint`, else the centroid of the target nodes); a force with a `referencePoint` (remote force) is a FORCE on such a
 * reference GRID at that point.
 * @failure target without nodes / faces -> FEA_TARGET_UNRESOLVED; a moment on fewer than 3 nodes, or a moment / remote force on nodes that cannot carry it (collinear about their line) -> FEA_LOAD_INVALID; pressure on a non-tetrahedron element or a bad face -> FEA_LOAD_INVALID; id overflow -> FEA_BDF_ID_TOO_LARGE
 */
export function loadCards(ctx: DeckContext, loadCase: string, sid: number, ids: FreeIds, track: Rounding): LoadCards | DeckRefusal {
  const forces = new Map<number, Vec3>();
  const out: LoadCards = { loads: [], rigid: [], comments: [] };
  const gravity: [number, number, number] = [0, 0, 0];
  const elements = new Map(
    ctx.mesh.blocks.flatMap((block) =>
      block.elements.map((element) => [element[0] ?? -1, { type: block.type, nodes: element.slice(1) }] as const),
    ),
  );
  const position = new Map(ctx.mesh.nodes.map((node) => [node[0], [node[1], node[2], node[3]] as Vec3] as const));
  const sidText = String(sid);
  for (const id of ctx.analysis.loadOrder) {
    const load: FeaLoad | undefined = ctx.analysis.loads[id];
    if (load === undefined || load.loadCase !== loadCase) continue;
    const key = `L_${id}`;
    const nodes = nodesOf(ctx, key);
    out.comments.push(`$ llull: load '${id}' ${load.kind} in load case ${loadCase}`);
    if (load.kind === 'inertial')
      return refusal(
        'FLL_INERTIAL_UNSUPPORTED',
        `inertial load '${id}' (${load.name}) is written to CalculiX decks only: the Nastran export has no body-force field`,
        [id],
      );
    if (load.kind === 'gravity' && load.vector !== undefined)
      load.vector.forEach((component, axis) => void (gravity[axis] = (gravity[axis] ?? 0) + component));
    else if (load.kind === 'force' && load.vector !== undefined) {
      if (nodes.length === 0) return refusal('FEA_TARGET_UNRESOLVED', `force '${id}' (${load.name}) has no nodes in the mesh`, [id]);
      if (load.distribution === 'per_length' || targetKind(ctx, load.target?.entityId) === 'beam') {
        const carried = beamForces(ctx, id, load, nodes);
        if ('code' in carried) return carried;
        for (const [node, vector] of carried) add(forces, node, vector);
        continue;
      }
      if (load.referencePoint !== undefined) {
        const refused = momentCards(ctx, { id, load, vector: load.vector, nodes, card: 'FORCE' }, { position, ids, out, sidText, track });
        if (refused !== null) return refused;
        continue;
      }
      const weights = load.distribution === 'per_node' ? null : consistentWeights(ctx, key);
      const shares: [number, number][] =
        weights !== null ? [...weights] : nodes.map((node) => [node, load.distribution === 'per_node' ? 1 : 1 / nodes.length]);
      for (const [node, share] of shares) add(forces, node, [load.vector[0] * share, load.vector[1] * share, load.vector[2] * share]);
    } else if (load.kind === 'moment' && load.vector !== undefined && targetKind(ctx, load.target?.entityId) === 'beam') {
      if (nodes.length === 0) return refusal('FEA_TARGET_UNRESOLVED', `moment '${id}' (${load.name}) has no nodes in the mesh`, [id]);
      const moments = beamMoments(ctx, load, nodes, sidText, track);
      if ('code' in moments) return moments;
      appendAll(out.loads, moments);
    } else if (load.kind === 'moment' && load.vector !== undefined) {
      const refused = momentCards(ctx, { id, load, vector: load.vector, nodes, card: 'MOMENT' }, { position, ids, out, sidText, track });
      if (refused !== null) return refused;
    } else if (load.kind === 'pressure' && load.magnitude !== undefined) {
      const refused = pressureCards(ctx, { id, load, magnitude: load.magnitude, key }, { elements, out, sidText, track });
      if (refused !== null) return refused;
    }
  }
  for (const node of [...forces.keys()].sort((a, b) => a - b)) {
    const { magnitude, direction } = unit(forces.get(node) ?? [0, 0, 0]);
    if (magnitude === 0) continue;
    const fields = [
      sidText,
      String(node),
      '',
      real(magnitude, 'force', track),
      ...direction.map((component) => real(component, 'force direction', track)),
    ];
    const badField = fields.find(failed);
    if (badField !== undefined) return badField as DeckRefusal;
    appendAll(out.loads, cardLines('FORCE', fields as string[]));
  }
  const { magnitude, direction } = unit(gravity);
  if (magnitude > 0) {
    const fields = [
      sidText,
      '',
      real(magnitude, 'gravity', track),
      ...direction.map((component) => real(component, 'gravity direction', track)),
    ];
    const badField = fields.find(failed);
    if (badField !== undefined) return badField as DeckRefusal;
    appendAll(out.loads, cardLines('GRAV', fields as string[]));
  }
  return out;
}
