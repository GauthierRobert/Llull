/**
 * Post-solve cross-check of a free-body (inertial-relief) case (14 FLL-M2b): with a 3-2-1 support the solved reactions must be near zero,
 * since they carry only the residual of the loads. CalculiX prints RF = reaction + the external load of the node, so the deck's own nodal
 * loads at the support nodes (concentrated forces, the consistent share of the body force: integral N_i det J over the real element,
 * `tetShares.ts`) are subtracted before the comparison. The RF convention (same sign as the external load) and the totals layout are
 * confirmed on CalculiX 2.21 (ccxFlightRelief), so check_analysis reports a failure as an error.
 */

import type { AnalysisCase, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { buildDeckContext, loadCasesOf, type DeckContext } from '../decks/context';
import { caseLoads, supportReactionSet, type LoadAccumulator } from '../decks/mechanical';
import { bodyLoadScales, centrifugalAt, deckBody, lumpedFieldAt, partDensity, type BodyLoadScales } from './reliefBodyForce';
import { bodyForceLoads, bodyForceShares } from './tetShares';
import { add3, cross3, hypot3, scale3, sub3 } from '@lib/vec3';

/**
 * Solved reaction (force and moment about the centre of mass) above which a free-body case is flagged, relative to the GROSS load (sum of the
 * magnitudes of the applied loads and the body force): 10 x the 1e-4 gate of the pre-solve balance, for the .dat print precision. The moment gate
 * also allows the centroid lumping of the rotation terms (FLL-D2), computed from the mesh (reliefBodyForce.ts).
 */
export const SOLVED_RELIEF_TOLERANCE = 1e-3;

const FLOAT_FLOOR = 1e-12;
const DOF_AXIS: Readonly<Record<string, number>> = { ux: 0, uy: 1, uz: 2 };
interface AppliedScale {
  readonly appliedForce: number;
  readonly appliedMoment: number;
}

interface SolvedReliefCase {
  readonly loadCase: string;
  readonly appliedForce: number;
  /** The moment gate scale: max(applied moment, gross body moment). */
  readonly momentScale: number;
  /** |moment the deck's centroid lumping of the rotation terms makes the supports carry|: expected in the reaction, subtracted as a vector before the gate (0 without rotation terms, FLL-D2). */
  readonly lumping: number;
  /** |moment reaction - lumping moment|: the part of the moment reaction the lumping does not explain (gated at the tolerance). */
  readonly momentResidual: number;
  /** |sum of the support reactions| and |sum of their moments about the centre of mass| (analysis units). */
  readonly reactionForce: number;
  readonly reactionMoment: number;
  readonly balanced: boolean;
}

export interface SolvedRelief {
  readonly cases: readonly SolvedReliefCase[];
  /** Load cases the check could not read (no RF table, a pressure, an element type without consistent shares, a part without material). */
  readonly unassessed: readonly string[];
}

interface Support {
  readonly id: string;
  readonly nodes: readonly number[];
  readonly held: readonly number[];
  readonly point: Vec3;
}

interface Touching {
  readonly entityId: string;
  readonly type: string;
  readonly element: readonly number[];
}

const ZERO: Vec3 = [0, 0, 0];

/** The free-body supports with nodes in the mesh: their node set, held dofs (0 = x) and mean node position. */
function supportsOf(ctx: DeckContext, coordinates: ReadonlyMap<number, Vec3>): Support[] {
  const supports: Support[] = [];
  for (const id of ctx.analysis.constraintOrder) {
    const constraint = ctx.analysis.constraints[id];
    const nodes = Object.hasOwn(ctx.mesh.nodeSets, `C_${id}`) ? (ctx.mesh.nodeSets[`C_${id}`] ?? []) : [];
    if (constraint?.freeBody !== true || nodes.length === 0) continue;
    const held = Object.keys(constraint.dofs ?? {}).flatMap((dof) => DOF_AXIS[dof] ?? []);
    const point = scale3(
      nodes.reduce<Vec3>((sum, node) => add3(sum, coordinates.get(node) ?? ZERO), ZERO),
      1 / nodes.length,
    );
    supports.push({ id, nodes, held, point });
  }
  return supports;
}

/** Elements that contain one of `nodes`, with their part and element type. */
function touchingElements(mesh: FeMeshArtifact, nodes: ReadonlySet<number>): Touching[] {
  return mesh.blocks.flatMap((block) =>
    block.elements
      .filter((element) => element.slice(1).some((node) => nodes.has(node)))
      .map((element) => ({ entityId: block.entityId, type: block.type, element })),
  );
}

/** Consistent body-force load of the elements in `touching` on node `node`, or the reason it cannot be computed. */
function bodyLoadAt(
  ctx: DeckContext,
  acc: LoadAccumulator,
  touching: readonly Touching[],
  coordinates: ReadonlyMap<number, Vec3>,
  node: number,
): Vec3 | string {
  let total: Vec3 = ZERO;
  for (const { entityId, type, element } of touching.filter((entry) => entry.element.indexOf(node, 1) > 0)) {
    const nodes = element.slice(1).map((id) => coordinates.get(id) ?? ZERO);
    const position = element.indexOf(node, 1) - 1;
    const share = bodyForceShares(type, nodes)?.[position];
    const rotating = bodyForceLoads(type, nodes, (point) => centrifugalAt(acc, point))?.[position];
    if (share === undefined || rotating === undefined)
      return `element type ${type} at a support node has no consistent body-force share here`;
    const density = partDensity(ctx, entityId);
    if (density === null) return `part '${entityId}' has no material`;
    // the uniform + alpha field is taken at the mean of the element nodes (one GRAV line per element, inertialBodyForce elementCentroids); CENTRIF is integrated by ccx
    const centroid = scale3(nodes.reduce<Vec3>(add3, ZERO), 1 / nodes.length);
    total = add3(total, scale3(add3(scale3(lumpedFieldAt(acc, centroid), share), rotating), density));
  }
  return total;
}

/** Summed RF (fx, fy, fz) printed for `set` at total time `time`, or null when the .dat has no such table. */
function printedReaction(results: FeResultsArtifact, set: string, time: number): Vec3 | null {
  const marker = ` FOR SET ${set} AND TIME`;
  for (const table of results.dat?.tables ?? []) {
    const [fx, fy, fz] = table.rows[0] ?? [];
    if (
      table.title.toLowerCase().startsWith('total force') &&
      table.title.toUpperCase().includes(marker) &&
      Math.abs(table.time - time) <= 1e-9 * Math.max(1, Math.abs(time)) &&
      fx !== undefined &&
      fy !== undefined &&
      fz !== undefined
    )
      return [fx, fy, fz];
  }
  return null;
}

/** Reaction of one support in one case: printed RF minus the nodal loads of its nodes, on its held dofs only; or the reason it is unread. */
function supportReaction(
  ctx: DeckContext,
  acc: LoadAccumulator,
  results: FeResultsArtifact,
  time: number,
  support: Support,
  coordinates: ReadonlyMap<number, Vec3>,
): Vec3 | string {
  const set = supportReactionSet(ctx, support.id);
  const printed = printedReaction(results, set, time);
  if (printed === null) return `no RF total of set ${set} at time ${time} in the .dat (solved before the reaction print: re-solve)`;
  const touching = touchingElements(ctx.mesh, new Set(support.nodes));
  let external: Vec3 = ZERO;
  for (const node of support.nodes) {
    const body = bodyLoadAt(ctx, acc, touching, coordinates, node);
    if (typeof body === 'string') return body;
    const nodal = (dof: number): number => acc.forces.get(`${node}:${dof}`)?.[2] ?? 0;
    external = add3(external, add3(body, [nodal(1), nodal(2), nodal(3)]));
  }
  const reaction = sub3(printed, external);
  const held = (axis: 0 | 1 | 2): number => (support.held.includes(axis) ? reaction[axis] : 0);
  return [held(0), held(1), held(2)];
}

/** Total time CalculiX printed for load case `index` (the last stored increment of step index + 1), or null when the solve has none. */
function caseTime(results: FeResultsArtifact, index: number): number | null {
  const steps = results.steps.filter((step) => step.step === index + 1);
  return steps.at(-1)?.time ?? null;
}

/**
 * Solved reactions of every load case of a free-body analysis against its applied load (`applied`, from the pre-solve balance; a case without
 * one is not assessed here, the pre-solve check already names it). `centre` = centre of mass, analysis units.
 * @invariant reaction = printed RF total of the support set - (CLOAD + consistent body force) of its nodes, held dofs only
 * @invariant scales are GROSS (a sum of magnitudes, never the net, which is 0 for a spin about the centre of mass): force = max(applied force,
 *   sum rho |field| V), moment = max(applied moment, sum rho V |r x field|); no cross floor between the two
 * @invariant balanced = |sum R| <= SOLVED_RELIEF_TOLERANCE x force scale and |sum (x - c) x R - L| <= SOLVED_RELIEF_TOLERANCE x moment scale (plus a
 *   1e-12 floor); L = the SIGNED moment the deck's centroid lumping of alpha (and CENTRIF on C3D4) makes the supports carry, computed from the mesh
 *   (reliefBodyForce.ts, FLL-D2): a torque imbalance partly cancelling L is not absorbed
 * @invariant only CLOAD and body loads at the support nodes are subtracted; a pressure case is unassessed
 * @failure no free-body support with nodes in the mesh, or not a static analysis -> null
 */
export function solvedRelief(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  applied: ReadonlyMap<string, AppliedScale>,
  centre: Vec3,
): SolvedRelief | null {
  if (analysis.type !== 'static') return null;
  const base = buildDeckContext(doc, analysis.id, mesh);
  if (base === null) return null;
  const ctx: DeckContext = { ...base, analysis };
  const coordinates = new Map(mesh.nodes.map((node): [number, Vec3] => [node[0], [node[1], node[2], node[3]]]));
  const supports = supportsOf(ctx, coordinates);
  if (supports.length === 0) return null;
  const cases: SolvedReliefCase[] = [];
  const unassessed: string[] = [];
  loadCasesOf(analysis).forEach(({ name }, index) => {
    const scales = applied.get(name);
    if (scales === undefined) return;
    const outcome = assessCase(ctx, results, { name, index }, supports, coordinates, centre);
    if (typeof outcome === 'string') {
      unassessed.push(`load case '${name}': ${outcome}`);
      return;
    }
    const { gross } = outcome;
    const appliedForce = Math.max(scales.appliedForce, gross.force);
    const momentScale = Math.max(scales.appliedMoment, gross.moment);
    const momentResidual = hypot3(sub3(outcome.momentVector, gross.lumping));
    const noise = FLOAT_FLOOR * (appliedForce + momentScale);
    const balanced =
      outcome.force <= SOLVED_RELIEF_TOLERANCE * appliedForce + noise && momentResidual <= SOLVED_RELIEF_TOLERANCE * momentScale + noise;
    cases.push({
      loadCase: name,
      reactionForce: outcome.force,
      reactionMoment: outcome.moment,
      appliedForce,
      momentScale,
      lumping: hypot3(gross.lumping),
      momentResidual,
      balanced,
    });
  });
  return { cases, unassessed };
}

/** Net reaction force and moment about `centre` of one load case, or the reason it cannot be read. */
function assessCase(
  ctx: DeckContext,
  results: FeResultsArtifact,
  { name, index }: { readonly name: string; readonly index: number },
  supports: readonly Support[],
  coordinates: ReadonlyMap<number, Vec3>,
  centre: Vec3,
): { readonly force: number; readonly moment: number; readonly momentVector: Vec3; readonly gross: BodyLoadScales } | string {
  const time = caseTime(results, index);
  if (time === null) return `the results have no step ${index + 1}`;
  const loads = caseLoads(ctx, name);
  if ('code' in loads) return loads.message;
  const acc = deckBody(ctx, loads);
  if (acc.pressures.size > 0) return 'a pressure load (its nodal share at the supports is not estimated)';
  let force: Vec3 = ZERO;
  let moment: Vec3 = ZERO;
  for (const support of supports) {
    const reaction = supportReaction(ctx, acc, results, time, support, coordinates);
    if (typeof reaction === 'string') return reaction;
    force = add3(force, reaction);
    moment = add3(moment, cross3(sub3(support.point, centre), reaction));
  }
  return { force: hypot3(force), moment: hypot3(moment), momentVector: moment, gross: bodyLoadScales(ctx, acc, coordinates, centre) };
}
