/** add_time_history: node / part (solid or shell) / shell-element / rigid-wall / contact time histories requested of an explicit case (§3 add_time_history, TR-EXP-10 /TH/*). */

import {
  MAX_HISTORY_ELEMENTS,
  SHELL_PART_QUANTITIES,
  TIME_HISTORY_QUANTITIES,
  type ExplicitSpec,
  type ExplicitTimeHistory,
} from '@core/model/explicit';
import { defineCommand, z } from '@core/commands/schema';
import { shellGridOf } from './mesh';
import type { CadDocument, Vec3 } from '@core/model/types';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { analysisIdSchema } from '../shared/schemas';
import { feaTargetSchema, targetProblem, toTarget } from '../shared/target';
import { refuseExplicit } from './codes';
import { MAX_HISTORY_INTERVALS, withinHistoryCap } from './defaults';
import { explicitCase, withSpec } from './model';

/** Most histories one case may request. */
const MAX_TIME_HISTORIES = 32;

/** The params that do not belong to `kind` (each kind has exactly one target param). */
function misplacedParams(kind: ExplicitTimeHistory['kind'], given: Readonly<Record<string, unknown>>): string[] {
  const own: Readonly<Record<ExplicitTimeHistory['kind'], string>> = {
    node: 'target',
    part: 'partId',
    element: 'partId',
    rigid_wall: 'wallId',
    contact: 'contactId',
  };
  const extra = Object.values(own).filter((param) => param !== own[kind] && given[param] !== undefined);
  return kind === 'element' ? extra : [...extra, ...['elementIds', 'pointsNear'].filter((param) => given[param] !== undefined)];
}

/** The id of the wall given by id or name. */
const resolveWall = (spec: ExplicitSpec, idOrName: string): string | undefined =>
  Object.hasOwn(spec.rigidWalls, idOrName) ? idOrName : spec.rigidWallOrder.find((id) => spec.rigidWalls[id]?.name === idOrName);

/** The id of the contact given by id or name. */
const resolveContact = (spec: ExplicitSpec, idOrName: string): string | undefined => {
  const contacts = spec.contacts ?? {};
  return Object.hasOwn(contacts, idOrName) ? idOrName : (spec.contactOrder ?? []).find((id) => contacts[id]?.name === idOrName);
};

type Recorded = Pick<ExplicitTimeHistory, 'target' | 'wallId' | 'contactId' | 'elementIds' | 'grid'>;

/** The target of a kind element request: a shell part of the case plus `pointsNear` or `elementIds` (1 to `MAX_HISTORY_ELEMENTS` of them), or the refusal. */
function elementTarget(
  caseOf: {
    readonly analysisId: string;
    readonly parts: Readonly<Record<string, unknown>>;
    readonly shells: Readonly<Record<string, unknown>>;
    readonly grid: readonly [number, number] | undefined;
  },
  given: {
    readonly partId: string | undefined;
    readonly elementIds: readonly number[] | undefined;
    readonly pointsNear: readonly Vec3[] | undefined;
  },
  refuse: {
    readonly fail: (code: string, message: string, paths: readonly string[]) => CommandResult;
    readonly invalid: (message: string, paths: readonly string[]) => CommandResult;
  },
): Recorded | CommandResult {
  const { partId, elementIds, pointsNear } = given;
  if (partId === undefined) return refuse.invalid('kind element needs partId', ['partId']);
  if (!Object.hasOwn(caseOf.parts, partId))
    return refuse.fail('EXP_TARGET_NOT_IN_CASE', `'${partId}' is not a part of '${caseOf.analysisId}'`, ['partId']);
  if (!Object.hasOwn(caseOf.shells, partId))
    return refuse.invalid(`kind element needs a part meshed as shells ('${partId}' is a solid part: set_explicit_shell)`, ['partId']);
  if ((elementIds === undefined) === (pointsNear === undefined))
    return refuse.invalid('kind element needs exactly one of pointsNear (preferred) or elementIds', ['pointsNear', 'elementIds']);
  const listed = elementIds ?? pointsNear ?? [];
  const path = elementIds === undefined ? 'pointsNear' : 'elementIds';
  if (listed.length === 0) return refuse.invalid(`kind element needs ${path} (1 to ${MAX_HISTORY_ELEMENTS})`, [path]);
  if (listed.length > MAX_HISTORY_ELEMENTS)
    return refuse.fail(
      'EXP_TIME_HISTORY_TOO_MANY_ELEMENTS',
      `${listed.length} elements listed, at most ${MAX_HISTORY_ELEMENTS} per history`,
      [path],
    );
  if (elementIds === undefined) return { target: { entityId: partId, pointsNear: pointsNear ?? [] } };
  if (new Set(elementIds).size !== elementIds.length) return refuse.invalid('elementIds repeat', ['elementIds']);
  const { grid } = caseOf;
  if (grid === undefined) return refuse.invalid('elementIds need the structured_hex mesh and a box part (use pointsNear)', ['elementIds']);
  const outside = elementIds.find((element) => element >= grid[0] * grid[1]);
  if (outside !== undefined)
    return refuse.invalid(`element ${outside} is outside the ${grid[0]}x${grid[1]} shell grid of '${partId}'`, ['elementIds']);
  return { target: { entityId: partId }, elementIds, grid };
}

/** Why the quantities / interval of a request do not fit its kind and the case timing, if they do not. */
function requestProblem(
  spec: ExplicitSpec,
  kind: ExplicitTimeHistory['kind'],
  quantities: readonly string[],
  intervalS: number | undefined,
): { readonly message: string; readonly paths: readonly string[] } | null {
  const allowed: readonly string[] = TIME_HISTORY_QUANTITIES[kind];
  const wrong = quantities.find((quantity) => !allowed.includes(quantity));
  if (wrong !== undefined) return { message: `'${wrong}' is not a ${kind} quantity (${allowed.join(', ')})`, paths: ['quantities'] };
  if (new Set(quantities).size !== quantities.length) return { message: 'quantities repeat', paths: ['quantities'] };
  if (intervalS !== undefined && !(intervalS > 0 && intervalS <= spec.endTimeS))
    return { message: `intervalS must satisfy 0 < intervalS <= end time (${spec.endTimeS} s)`, paths: ['intervalS'] };
  if (!withinHistoryCap(spec.endTimeS, intervalS ?? spec.historyIntervalS))
    return { message: `end time / interval must be at most ${MAX_HISTORY_INTERVALS} samples (raise intervalS)`, paths: ['intervalS'] };
  return null;
}

/** The `[nu, nv]` shell grid the structured_hex mesh gives a box part, or undefined (another mesh source, not a box). */
function shellGridOfPart(entity: CadDocument['entities'][string] | undefined, spec: ExplicitSpec): readonly [number, number] | undefined {
  if (entity?.kind !== 'box' || spec.mesh.kind !== 'structured_hex') return undefined;
  const { nu, nv } = shellGridOf(entity.size, spec.mesh.size);
  return [nu, nv];
}

/**
 * @affects doc.analysis.cases[analysisId].explicit.timeHistories (adds 1 request; affected: [analysisId, historyId])
 * @invariant ids `th-<step>.<k>`; quantities are the kind's own, in request order; intervalS absent = the case history interval (never defaulted)
 * @failure elementIds empty, repeated or over 16 -> EXP_TIME_HISTORY_INVALID / EXP_TIME_HISTORY_TOO_MANY_ELEMENTS; kind element on a solid part -> EXP_TIME_HISTORY_INVALID;
 *   unknown / non-explicit case / no controls -> FEA_ANALYSIS_NOT_FOUND / EXP_CASE_TYPE / EXP_CONTROLS_MISSING; duplicate name, 33rd
 *   history, repeated / wrong-kind quantities, intervalS outside (0, endTime], missing or extra target / partId / wallId for the kind,
 *   edge / plane-section targets -> EXP_TIME_HISTORY_INVALID; unresolvable target -> FEA_TARGET_UNRESOLVED / FEA_PART_NOT_IN_ANALYSIS;
 *   part not in the case -> EXP_TARGET_NOT_IN_CASE; wall id not in the case -> EXP_RIGID_WALL_NOT_FOUND; contact id / name not in the case
 *   -> EXP_CONTACT_NOT_FOUND; a shell-only quantity on a solid part -> EXP_TIME_HISTORY_INVALID
 */
export const addTimeHistory = defineCommand({
  name: 'add_time_history',
  description:
    'Request a time history of an explicit_dynamics case (run controls set first): kind node records displacement / velocity / acceleration of ' +
    'the nodes of `target` (a part with facesNear = all nodes on the nearest box face, or pointsNear = the nearest node; no edgesNear / ' +
    'intersectPlane); kind part records internal_energy / kinetic_energy / momentum / mass of the part `partId` (solid or shell part) and, for a part ' +
    'meshed as shells only, von_mises_max (largest over the thickness points and the two skins, extrapolated elastically and linearly from the two outer points, not capped at the flow stress) / plastic_strain_max (largest at the thickness points) and membrane_resultant_max / ' +
    "bending_moment_max (larger principal in-plane force / moment per unit width, largest over the part's shells; a shell part's kinetic_energy uses the solver's stabilised rotary inertia m*max(t^2/12, A/8) per corner); kind element records, for 1 to 16 shells of the shell part `partId` chosen by `pointsNear` (points in document units; the shell with the nearest centroid, preferred) or `elementIds` (grid indices i + nu*j, see the param), " +
    'membrane_force (N11, N22, N12 per unit width, force / length) / bending_moment (M11, M22, M12 per unit width, force) in the element local axes (corotational: e3 = unit((x3-x1)x(x4-x2)), e1 = the 1->2 edge projected on the plane, e2 = e3 x e1; bottom = -e3, top = +e3; tension at the top face gives a negative bending moment), von_mises (per element: bottom skin at -t/2, each thickness point bottom to top, top skin at +t/2, extrapolated elastically and linearly from the two outer points, not capped at the flow stress) and plastic_strain (per element: each thickness point bottom to top); a sample holds the listed elements one after the other (components = listed shells x numbers per shell); kind rigid_wall records ' +
    'normal_force / normal_impulse / energy of the wall `wallId` (its rw- id, affected[1] of add_rigid_wall, or its name); kind contact records ' +
    "normal_force (sum of the penalty normal force magnitudes, >= 0; the last sample is the last step's force) / normal_impulse (cumulative sum of force magnitudes x time: at least the momentum transferred normal to the interface, equal for a flat one) / energy (cumulative work absorbed by the " +
    'contact springs and friction; net work, can be negative) of the contact `contactId` (its ct- id, affected[1] of add_contact, or its name). `intervalS` (seconds) overrides the case history ' +
    'interval of set_explicit_controls; omit it to follow that interval. Names are unique, at most 32 histories per case. Returns the history id ' +
    '(th-) in affected[1]; remove it with delete_analysis_item.',
  params: z.object({
    analysisId: analysisIdSchema,
    name: z.string().min(1).describe('Unique name within the case, e.g. "tip_velocity".'),
    kind: z
      .enum(['node', 'part', 'element', 'rigid_wall', 'contact'])
      .describe('What is recorded: nodes, a whole part, listed shells of a shell part, a rigid wall or a contact.'),
    target: feaTargetSchema.optional().describe('Kind node only: the part and the faces / points whose nodes are recorded.'),
    partId: z
      .string()
      .optional()
      .describe('Kinds part and element: id of a part of the case (element: a part meshed as shells, see set_explicit_shell).'),
    pointsNear: z
      .array(z.tuple([z.number(), z.number(), z.number()]))
      .optional()
      .describe(
        'Kind element only (preferred): 1 to 16 points [x, y, z] in document units; each selects the shell of `partId` whose centroid is nearest (repeats dropped), resolved when the case runs.',
      ),
    elementIds: z
      .array(z.number().int().min(0))
      .optional()
      .describe(
        'Kind element only (advanced alternative to pointsNear): 1 to 16 distinct shell indices i + nu * j of the part grid (nu x nv cells, i along the in-plane axis u, j along v, both ascending from the box minimum; with the thin axis z, u = x and v = y; thin x: u = y, v = z; thin y: u = z, v = x). The grid is stored with the request: a changed mesh refuses the run, re-add the history.',
      ),
    wallId: z.string().optional().describe('Kind rigid_wall only: id (rw-...) or name of a rigid wall of the case.'),
    contactId: z.string().optional().describe('Kind contact only: id (ct-...) or name of a contact of the case.'),
    quantities: z
      .array(z.string())
      .min(1)
      .describe(
        'node: displacement | velocity | acceleration; part: internal_energy | kinetic_energy | momentum | mass (+ shell parts only: von_mises_max | plastic_strain_max | membrane_resultant_max | bending_moment_max); element: membrane_force | bending_moment | von_mises | plastic_strain; rigid_wall and contact: normal_force | normal_impulse | energy. No repeats.',
      ),
    intervalS: z
      .number()
      .optional()
      .describe('Sampling interval, seconds, 0 < intervalS <= end time; omit to use the case history interval.'),
  }),
  run: (
    doc,
    { analysisId, name, kind, target, partId, elementIds, pointsNear, wallId, contactId, quantities, intervalS },
  ): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseExplicit(doc, 'add_time_history', code, message, [analysisId], paths);
    const invalid = (message: string, paths: readonly string[]): CommandResult => fail('EXP_TIME_HISTORY_INVALID', message, paths);
    const found = explicitCase(doc, analysisId);
    if ('code' in found) return fail(found.code, found.message);
    const { analysisCase, spec } = found;
    if (spec === undefined) return fail('EXP_CONTROLS_MISSING', `analysis '${analysisId}' has no explicit controls yet`);
    const existing = spec.timeHistoryOrder ?? [];
    if (existing.length >= MAX_TIME_HISTORIES) return invalid(`'${analysisId}' already has ${MAX_TIME_HISTORIES} time histories`, ['name']);
    if (existing.some((id) => spec.timeHistories?.[id]?.name === name)) return invalid(`a time history named '${name}' exists`, ['name']);
    const problem = requestProblem(spec, kind, quantities, intervalS);
    if (problem !== null) return invalid(problem.message, problem.paths);
    const extra = misplacedParams(kind, { target, partId, wallId, contactId, elementIds, pointsNear });
    if (extra.length > 0) return invalid(`${extra.join(', ')} do not apply to kind ${kind}`, extra);
    let recorded: Recorded = {};
    if (kind === 'node') {
      if (target === undefined) return invalid('kind node needs a target', ['target']);
      if (target.edgesNear !== undefined || target.intersectPlane !== undefined)
        return invalid('edge and plane-section targets are not built for llull_explicit (use facesNear or pointsNear)', ['target']);
      const problem = targetProblem(doc, analysisCase, toTarget(target));
      if (problem !== null) return fail(problem.code, problem.message, ['target']);
      recorded = {
        target: {
          entityId: target.entityId,
          ...(target.facesNear !== undefined ? { facesNear: target.facesNear } : {}),
          ...(target.pointsNear !== undefined ? { pointsNear: target.pointsNear } : {}),
        },
      };
    } else if (kind === 'part') {
      if (partId === undefined) return invalid('kind part needs partId', ['partId']);
      if (!Object.hasOwn(analysisCase.parts, partId))
        return fail('EXP_TARGET_NOT_IN_CASE', `'${partId}' is not a part of '${analysisId}'`, ['partId']);
      const shellOnly = quantities.find((quantity) => (SHELL_PART_QUANTITIES as readonly string[]).includes(quantity));
      if (shellOnly !== undefined && !Object.hasOwn(spec.shells ?? {}, partId))
        return invalid(`'${shellOnly}' needs a part meshed as shells ('${partId}' is a solid part)`, ['quantities']);
      recorded = { target: { entityId: partId } };
    } else if (kind === 'element') {
      const grid = partId === undefined ? undefined : shellGridOfPart(doc.entities[partId], spec);
      const listed = elementTarget(
        { analysisId, parts: analysisCase.parts, shells: spec.shells ?? {}, grid },
        { partId, elementIds, pointsNear },
        { fail, invalid },
      );
      if ('summary' in listed) return listed;
      recorded = listed;
    } else if (kind === 'contact') {
      if (contactId === undefined) return invalid('kind contact needs contactId', ['contactId']);
      const resolved = resolveContact(spec, contactId);
      if (resolved === undefined) return fail('EXP_CONTACT_NOT_FOUND', `no contact '${contactId}' in '${analysisId}'`, ['contactId']);
      recorded = { contactId: resolved };
    } else {
      if (wallId === undefined) return invalid('kind rigid_wall needs wallId', ['wallId']);
      const resolved = resolveWall(spec, wallId);
      if (resolved === undefined) return fail('EXP_RIGID_WALL_NOT_FOUND', `no rigid wall '${wallId}' in '${analysisId}'`, ['wallId']);
      recorded = { wallId: resolved };
    }
    const history: ExplicitTimeHistory = { name, kind, ...recorded, quantities, ...(intervalS !== undefined ? { intervalS } : {}) };
    const id = nextId('th');
    const next: ExplicitSpec = {
      ...spec,
      timeHistories: { ...(spec.timeHistories ?? {}), [id]: history },
      timeHistoryOrder: [...existing, id],
    };
    return changed(
      withSpec(doc, analysisCase, next),
      `add_time_history: ${id} '${name}' ${kind} ${quantities.join(', ')}${intervalS !== undefined ? ` every ${intervalS} s` : ' at the case history interval'} in ${analysisId} (${existing.length + 1}/${MAX_TIME_HISTORIES}).`,
      [analysisId, id],
    );
  },
});
