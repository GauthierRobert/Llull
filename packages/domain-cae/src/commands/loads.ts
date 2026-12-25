/** add_fea_load / update_fea_load: mechanical loads of an analysis (force, pressure, gravity). */

import type { AnalysisCase, FeaLoad, LoadCategory } from '@core/model/analysis';
import type { FeaTarget } from '@core/model/feaTarget';
import type { Vec3 } from '@core/model/vectors';
import type { CadDocument } from '@core/model/types';
import { defineCommand, vec3, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { caseOf, withCase } from '../shared/access';
import { refuseCode } from '../shared/codes';
import { loadCaseNameProblem } from '../shared/names';
import { bindFaces, faceNamesSchema, recordingFaces } from '../shared/faceBinding';
import { analysisIdSchema } from '../shared/schemas';
import { feaTargetSchema, targetDistanceWarning, targetProblem, toTarget, type FeaTargetInput } from '../shared/target';

type LoadKind = 'force' | 'pressure' | 'gravity' | 'moment';
interface LoadFields {
  readonly target?: FeaTargetInput | undefined;
  readonly vector?: Vec3 | undefined;
  readonly magnitude?: number | undefined;
  readonly distribution?: 'total' | 'per_node' | 'per_length' | undefined;
  readonly referencePoint?: Vec3 | undefined;
}

const RELEVANT: Readonly<Record<LoadKind, readonly (keyof LoadFields)[]>> = {
  force: ['target', 'vector', 'distribution', 'referencePoint'],
  pressure: ['target', 'magnitude'],
  gravity: ['vector'],
  moment: ['target', 'vector', 'referencePoint'],
};

const UNITS_NOTE =
  'in the case unitSystem: N-mm-t-s -> N, MPa, mm/s^2 (9.81 m/s^2 = 9810); N-m-kg-s -> N, Pa, m/s^2; lbf-in-slinch-s -> lbf, psi, in/s^2';

const loadFieldsSchema = {
  target: feaTargetSchema
    .optional()
    .describe(
      'force / pressure / moment: the faces (edges, points for force) the load acts on. A moment or a remote force (referencePoint) needs a face, an edge or at least three points (the deck refuses collinear target nodes). Not for gravity.',
    ),
  vector: vec3(
    `force / gravity: direction and magnitude [x, y, z]; moment: the moment vector [mx, my, mz] by the right-hand rule in force x length of the unit system (N-mm-t-s: N.mm, N-m-kg-s: N.m, lbf-in-slinch-s: lbf.in) (${UNITS_NOTE}). Not for pressure.`,
  ).optional(),
  magnitude: z
    .number()
    .optional()
    .describe(`pressure only: positive pushes INTO the material (compressive), negative pulls (${UNITS_NOTE}).`),
  distribution: z
    .enum(['total', 'per_node', 'per_length'])
    .optional()
    .describe(
      'force only: "total" (default) spreads the vector over the target; "per_node" applies it at every target node; "per_length" (BEAM parts only, refused on any other part) takes vector as a force per unit LENGTH ' +
        '(case unit system: N-mm-t-s -> N/mm, N-m-kg-s -> N/m, lbf-in-slinch-s -> lbf/in) acting along the WHOLE length of the beam part named by target.entityId, written as consistent nodal shares ' +
        '(B32: L/6, 4L/6, L/6 per element; B31: L/2); the target points are only checked to lie on that beam (give one pointsNear on it, e.g. the start), the load covers every node of the part, joints included; not with referencePoint.',
    ),
  referencePoint: vec3(
    'force: point [x, y, z] in document units the force acts at (a remote force, e.g. a load applied through a fitting that is not modelled): the target carries it like a unit-weight RBE3, ' +
      'F / n at each target node plus the couple (point - target centroid) x F; not with distribution "per_node". ' +
      'moment: point the moment acts about; the Nastran BDF export puts the RBE3 reference node there (default: the centroid of the target nodes); the CalculiX deck applies a pure couple, which has no reference point.',
  ).optional(),
};

/** Params the kind does not use (an explicit unused param is an error, never silently dropped). */
function irrelevantParams(kind: LoadKind, fields: LoadFields): string[] {
  return (Object.keys(fields) as (keyof LoadFields)[]).filter((key) => fields[key] !== undefined && !RELEVANT[kind].includes(key));
}

/** Why a per-length line load is refused (a referencePoint, a part that is not a beam), or null (also for any other load). */
function lineLoadProblem(analysisCase: AnalysisCase, load: FeaLoad, target: FeaTarget): string | null {
  if (load.kind !== 'force' || load.distribution !== 'per_length') return null;
  if (load.referencePoint !== undefined) return 'a per-length line load acts along the beam: it takes no referencePoint';
  const part = analysisCase.parts[target.entityId];
  return part?.kind === 'beam'
    ? null
    : `a per-length line load (distribution "per_length") is only built for beam parts: '${target.entityId}' is ${part === undefined ? 'not a part' : `a ${part.kind} part`}; use distribution "total" or "per_node"`;
}

function problemOf(doc: CadDocument, analysisCase: AnalysisCase, load: FeaLoad): { code: string; message: string } | null {
  const invalid = (message: string): { code: string; message: string } => ({ code: 'FEA_LOAD_INVALID', message });
  const caseProblem = loadCaseNameProblem(load.loadCase);
  if (caseProblem !== null) return invalid(caseProblem);
  if (load.kind === 'gravity') {
    if (load.vector === undefined || !load.vector.every(Number.isFinite) || load.vector.every((c) => c === 0))
      return invalid('gravity needs a non-zero finite vector');
    return null;
  }
  if (load.target === undefined) return invalid(`${load.kind} needs a target`);
  const target = targetProblem(doc, analysisCase, load.target);
  if (target !== null) return target;
  if (
    (load.kind === 'force' || load.kind === 'moment') &&
    (load.vector === undefined || !load.vector.every(Number.isFinite) || load.vector.every((c) => c === 0))
  )
    return invalid(`${load.kind} needs a non-zero finite vector`);
  const perLength = lineLoadProblem(analysisCase, load, load.target);
  if (perLength !== null) return invalid(perLength);
  const remote = load.kind === 'force' && load.referencePoint !== undefined;
  if (
    (load.kind === 'moment' || remote) &&
    (load.target.facesNear?.length ?? 0) === 0 &&
    (load.target.edgesNear?.length ?? 0) === 0 &&
    (load.target.pointsNear?.length ?? 0) < 3
  )
    return invalid(
      `a ${remote ? 'remote force' : 'moment'} needs a face (facesNear), an edge (edgesNear) or at least three pointsNear: it is carried by several nodes`,
    );
  if (load.referencePoint !== undefined && !load.referencePoint.every(Number.isFinite)) return invalid('referencePoint must be finite');
  if (load.kind === 'force' && load.referencePoint !== undefined && load.distribution === 'per_node')
    return invalid('a remote force (referencePoint) is spread over the target as one total force: use distribution "total"');
  if (load.kind === 'pressure' && (load.magnitude === undefined || !Number.isFinite(load.magnitude) || load.magnitude === 0))
    return invalid('pressure needs a non-zero finite magnitude');
  return null;
}

const summarize = (load: FeaLoad): string => {
  const value =
    load.kind === 'pressure'
      ? `p=${load.magnitude}`
      : `[${(load.vector ?? []).join(', ')}]${load.distribution === 'per_length' ? ' per unit length along the whole beam' : ''}`;
  const remote = load.kind === 'force' && load.referencePoint !== undefined ? ` acting at [${load.referencePoint.join(', ')}]` : '';
  return `${load.kind} ${value}${remote}, case '${load.loadCase}' (${load.category})`;
};

/**
 * @affects doc.analysis.cases[analysisId].loads (adds 1 load, id `fl-<step>.<k>`; affected: [loadId])
 * @invariant kernel-optional: with an exact kernel the names of the target faces are recorded and the target follows them (shared/faceBinding)
 * @invariant stores only the fields the kind uses; category defaults to limit and loadCase to LC1 (named in the summary)
 * @failure unknown analysis, bad target / vector / magnitude, parameter not used by the kind, a moment on a single point -> refusal, unchanged doc
 */
export const addFeaLoad = defineCommand({
  name: 'add_fea_load',
  description:
    'Add a mechanical load to an analysis, returning the load id in affected[0]. kind: force (vector on target faces / edges / points; ' +
    '"total" spreads it, "per_node" applies it at each node), pressure (magnitude normal to the target faces, positive = into the ' +
    'material) or gravity (acceleration vector, no target). On a beam part a force with distribution "per_length" is a line load (force per unit length over the whole part). Magnitudes are in the unit system of the analysis (see describe_analysis, ' +
    'case.unitSystem; N-mm-t-s: N, MPa and gravity 9810 mm/s^2). loadCase groups loads solved together; category limit | ultimate ' +
    'drives later margin factors. A force with a referencePoint is a remote force: it acts at that point and the target carries it like a unit-weight RBE3 (CalculiX: statically equivalent nodal forces; Nastran BDF: FORCE on an RBE3 reference node at the point). A moment (kind moment, vector = [mx, my, mz], optional referencePoint) is applied in the CalculiX deck as a statically equivalent couple of nodal forces on the target face / edge nodes (no rigid coupling) and in the Nastran BDF export as a MOMENT on an RBE3 reference node. On a BEAM part, distribution "per_length" makes a force a line load: vector = force per unit length over the whole part (see distribution). The target is given as points near the topology (see add_fea_constraint).',
  params: z.object({
    analysisId: analysisIdSchema,
    name: z.string().min(1).describe('Display name, e.g. "tip load".'),
    kind: z.enum(['force', 'pressure', 'gravity', 'moment']).describe('Load type.'),
    loadCase: z
      .string()
      .optional()
      .describe('Load case name this load belongs to: 1-40 letters, digits or underscores (e.g. "LC1", "landing_2"). Default "LC1".'),
    category: z.enum(['limit', 'ultimate']).optional().describe('limit (default) or ultimate load.'),
    ...loadFieldsSchema,
    faceNames: faceNamesSchema,
  }),
  annotations: { kernelOptional: true },
  run: (doc, { analysisId, name, kind, loadCase = 'LC1', category = 'limit', faceNames, ...fields }, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [analysisId], paths: readonly string[] = []): CommandResult =>
      refuseCode(doc, 'add_fea_load', code, message, ids, paths);
    const analysisCase = caseOf(doc, analysisId);
    if (analysisCase === undefined) return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId], ['analysisId']);
    const unused = irrelevantParams(kind, fields);
    if (unused.length > 0) return fail('FEA_LOAD_INVALID', `${unused.join(', ')} do not apply to a ${kind} load`, [analysisId], unused);
    const bound = fields.target === undefined ? null : bindFaces(doc, toTarget(fields.target), faceNames, ctx?.kernel ?? null);
    const load: FeaLoad = {
      id: nextId('fl'),
      name,
      loadCase,
      category: category satisfies LoadCategory,
      kind,
      ...(bound !== null ? { target: bound.target } : {}),
      ...(fields.vector !== undefined ? { vector: fields.vector } : {}),
      ...(fields.magnitude !== undefined ? { magnitude: fields.magnitude } : {}),
      ...(kind === 'force' ? { distribution: fields.distribution ?? 'total' } : {}),
      ...(fields.referencePoint !== undefined ? { referencePoint: fields.referencePoint } : {}),
    };
    const problem = problemOf(doc, analysisCase, load);
    if (problem !== null) return fail(problem.code, problem.message, [analysisId, ...(load.target ? [load.target.entityId] : [])]);
    const next: AnalysisCase = {
      ...analysisCase,
      loads: { ...analysisCase.loads, [load.id]: load },
      loadOrder: [...analysisCase.loadOrder, load.id],
    };
    return recordingFaces(
      bound,
      changed(
        withCase(doc, next),
        `add_fea_load: '${load.id}' (${name}) ${summarize(load)} in '${analysisId}'.${bound !== null ? `${targetDistanceWarning(doc, bound.target)}${bound.note}` : ''}`,
        [load.id],
      ),
    );
  },
});

/**
 * @affects doc.analysis.cases[analysisId].loads[loadId] (given fields replaced; the kind never changes)
 * @invariant kernel-optional: a new target is bound to its faces like add_fea_load
 * @failure unknown analysis / load, parameter not used by the load's kind, invalid result -> refusal, unchanged doc
 */
export const updateFeaLoad = defineCommand({
  name: 'update_fea_load',
  description:
    'Change an existing load: name, loadCase, category, target, vector, magnitude, distribution or referencePoint (clearReferencePoint removes it). Only the given fields change; the kind ' +
    'cannot change (delete and add instead); a field the kind does not use is refused. The result is validated like add_fea_load.',
  params: z.object({
    analysisId: analysisIdSchema,
    loadId: z.string().describe('Load id (affected[0] of add_fea_load, or see describe_analysis).'),
    name: z.string().min(1).optional().describe('New display name.'),
    loadCase: z.string().optional().describe('New load case name: 1-40 letters, digits or underscores.'),
    category: z.enum(['limit', 'ultimate']).optional().describe('New category.'),
    ...loadFieldsSchema,
    clearReferencePoint: z
      .boolean()
      .optional()
      .describe('true removes the referencePoint: a remote force becomes a force on its target again (not together with referencePoint).'),
    faceNames: faceNamesSchema,
  }),
  annotations: { kernelOptional: true },
  run: (doc, { analysisId, loadId, name, loadCase, category, clearReferencePoint, faceNames, ...fields }, ctx): CommandResult => {
    const fail = (
      code: string,
      message: string,
      ids: readonly string[] = [analysisId, loadId],
      paths: readonly string[] = [],
    ): CommandResult => refuseCode(doc, 'update_fea_load', code, message, ids, paths);
    const analysisCase = caseOf(doc, analysisId);
    if (analysisCase === undefined) return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId], ['analysisId']);
    const existing = Object.hasOwn(analysisCase.loads, loadId) ? analysisCase.loads[loadId] : undefined;
    if (existing === undefined) return fail('FEA_LOAD_NOT_FOUND', `no load '${loadId}' in '${analysisId}'`);
    if (existing.kind === 'inertial')
      return fail('FEA_LOAD_INVALID', `'${loadId}' is an inertial flight load: re-run export_flight_loads instead of editing it`);
    const unused = irrelevantParams(existing.kind, fields);
    if (unused.length > 0)
      return fail('FEA_LOAD_INVALID', `${unused.join(', ')} do not apply to a ${existing.kind} load`, undefined, unused);
    if (clearReferencePoint === true && fields.referencePoint !== undefined)
      return fail('FEA_LOAD_INVALID', 'give referencePoint or clearReferencePoint, not both', undefined, ['clearReferencePoint']);
    if (clearReferencePoint === true && existing.referencePoint === undefined)
      return fail('FEA_LOAD_INVALID', `'${loadId}' has no referencePoint to clear`, undefined, ['clearReferencePoint']);
    const bound = fields.target === undefined ? null : bindFaces(doc, toTarget(fields.target), faceNames, ctx?.kernel ?? null);
    const { referencePoint: _cleared, ...kept } = existing;
    const updated: FeaLoad = {
      ...(clearReferencePoint === true ? kept : existing),
      ...(name !== undefined ? { name } : {}),
      ...(loadCase !== undefined ? { loadCase } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(bound !== null ? { target: bound.target } : {}),
      ...(fields.vector !== undefined ? { vector: fields.vector } : {}),
      ...(fields.magnitude !== undefined ? { magnitude: fields.magnitude } : {}),
      ...(fields.distribution !== undefined ? { distribution: fields.distribution } : {}),
      ...(fields.referencePoint !== undefined ? { referencePoint: fields.referencePoint } : {}),
    };
    const problem = problemOf(doc, analysisCase, updated);
    if (problem !== null) return fail(problem.code, problem.message);
    const next: AnalysisCase = { ...analysisCase, loads: { ...analysisCase.loads, [loadId]: updated } };
    return recordingFaces(
      bound,
      changed(
        withCase(doc, next),
        `update_fea_load: '${loadId}' (${updated.name}) now ${summarize(updated)} in '${analysisId}'.${bound !== null ? `${targetDistanceWarning(doc, bound.target)}${bound.note}` : ''}`,
        [loadId],
      ),
    );
  },
});
