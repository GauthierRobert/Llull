/** `route_containment` (ELC §4, TR-ELC-01/02): a run of tray / ladder / basket / trunking / conduit with a spec bend at every turn, optional barriers and tiers. */

import { RELATIVE_ENTRY_HINT, relativePointSchema, resolveStartPoint } from '../../coordinates/relativeEntry';
import { defineCommand, looseVec3, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { len3 } from '@lib/vec3';
import { resolvePortId } from '../../../plant/piping/ports';
import { resolveServicePort } from '../../ports/model';
import { angleBetweenDeg, COMPASS_NAMES, legVector, unitVector } from '../../shared/linearRoute';
import { refuse } from '../codes';
import { routeData, routeFrame, routeNote } from '../../coordinates/routeFrame';
import { ductBankSection } from './ductBank';
import { framedRoute } from './framedRoute';
import {
  CONTAINMENT_TYPES,
  SEGREGATION_CLASSES,
  getElectrical,
  withElectrical,
  type ContainmentRun,
  type ContainmentSpec,
  type ContainmentType,
  type SegregationClass,
} from '../model';
import { buildGraph } from '../graph/containmentGraph';
import { newRunJunctionProblem } from '../graph/junctionFittings';
import { withRunEntities } from './derive';
import { extendRun } from './extendRun';
import { hostStart, branchProblem } from './hostStart';
import { legSectionProblem, runLegsOf, tierProblem } from './legChecks';
import { runGeometry } from './runGeometry';

/** First leg must leave the start direction within this angle, degrees (a numerical tolerance, not a design limit). */
const DIRECTION_TOLERANCE_DEG = 1;

export interface RunInput {
  readonly specId: string;
  readonly type: ContainmentType;
  readonly widthMm?: number | undefined;
  readonly heightMm?: number | undefined;
  readonly size?: string | undefined;
  readonly segregation?: SegregationClass | undefined;
  readonly barriers?: readonly number[] | undefined;
  readonly classes?: readonly SegregationClass[] | undefined;
}

type Invalid = { readonly ok: false; readonly code: string; readonly reason: string };

/** The way count, barriers and classes of a `duct_bank` input (one class for all ways via segregation, or one per way via classes), or the refusal. */
function ductBankInput(
  spec: ContainmentSpec,
  input: RunInput,
  bad: (reason: string) => Invalid,
): { readonly ok: true; readonly barriers: number[]; readonly classes: SegregationClass[]; readonly ways: number } | Invalid {
  const bank = ductBankSection(spec, input.size);
  if (bank === null)
    return bad(
      `duct bank "${input.size ?? ''}" is not in the spec (duct banks: ${(spec.ductBanks ?? []).map((config) => config.name).join(', ')})`,
    );
  if ((input.barriers ?? []).length > 0)
    return bad('a duct bank has one way per conduit: give classes (one per way) or segregation, not barriers');
  const classes = input.classes ?? (input.segregation === undefined ? [] : Array.from({ length: bank.ways }, () => input.segregation));
  if (classes.length !== bank.ways)
    return bad(
      `duct bank ${bank.config.name} has ${bank.ways} way(s) (${bank.config.rows} x ${bank.config.columns}): give one class per way (classes) or segregation for all`,
    );
  return {
    ok: true,
    barriers: Array.from({ length: bank.ways - 1 }, (_, k) => k + 1),
    classes: classes as SegregationClass[],
    ways: bank.ways,
  };
}

/** The section, partition classes and barriers of a run input checked against its spec, or the refusal. */
export function checkRunInput(
  spec: ContainmentSpec,
  input: RunInput,
): { readonly ok: true; readonly barriers: number[]; readonly classes: SegregationClass[]; readonly ways?: number } | Invalid {
  const bad = (reason: string): Invalid => ({ ok: false, code: 'ELC_ROUTE_INVALID', reason });
  if (input.type === 'reservation') {
    if (
      !(input.widthMm !== undefined && input.widthMm > 0 && Number.isFinite(input.widthMm)) ||
      !(input.heightMm !== undefined && input.heightMm > 0 && Number.isFinite(input.heightMm))
    )
      return bad('a reservation needs widthMm and heightMm > 0 (the space to keep free, mm)');
  } else if (input.heightMm !== undefined)
    return bad('heightMm is only for a reservation (the section height of other types comes from the spec)');
  else if (!spec.types.includes(input.type)) return bad(`spec ${spec.id} has no ${input.type} (types: ${spec.types.join(', ')})`);
  else if (input.type === 'duct_bank') return ductBankInput(spec, input, bad);
  else if (input.type === 'conduit') {
    if (!spec.conduitSizes.some((size) => size.size === input.size))
      return bad(`conduit size "${input.size ?? ''}" is not in the spec (sizes: ${spec.conduitSizes.map((size) => size.size).join(', ')})`);
  } else if (input.widthMm === undefined || !spec.widthsMm.includes(input.widthMm))
    return bad(`width ${input.widthMm ?? 'none'} mm is not a width of the spec (widths: ${spec.widthsMm.join(', ')})`);
  const barriers = [...(input.barriers ?? [])];
  const width = input.widthMm;
  if (
    barriers.length > 0 &&
    (input.type === 'conduit' ||
      width === undefined ||
      barriers.some((b, k) => !(b > 0 && b < width) || (k > 0 && b <= (barriers[k - 1] as number))))
  )
    return bad('barriers are positions across the width, strictly increasing and inside (0, width); conduit has none');
  const classes = input.classes ?? (input.segregation === undefined ? [] : [input.segregation]);
  if (classes.length !== barriers.length + 1)
    return bad(
      `${barriers.length} barrier(s) make ${barriers.length + 1} partition(s): give one class per partition (classes) or segregation for a single partition`,
    );
  return { ok: true, barriers, classes: [...classes] };
}

const legSchema = z.object({
  direction: z
    .union([z.enum(COMPASS_NAMES), looseVec3('Direction vector [dx, dy, dz] (normalised).')])
    .describe('Compass name ("+X", "-X", "+Y", "-Y", "+Z", "-Z") or a direction vector.'),
  length: z.number().describe('Leg length along the direction, mm; corner to corner (> 0).'),
  widthMm: z
    .number()
    .describe(
      'Width change: from this leg on the run has this width (a spec width); a reducer fitting of the spec sits at the start of the leg (ELC_NO_FITTING without one).',
    )
    .optional(),
  size: z
    .string()
    .describe('Conduit size change: from this leg on the conduit has this trade size; a spec reducer sits at the start of the leg.')
    .optional(),
});

const routeParams = z.object({
  specId: z.string().describe('Containment spec id (import_containment_spec).'),
  type: z.enum(CONTAINMENT_TYPES).describe('Containment type; must be one the spec lists.'),
  widthMm: z
    .number()
    .describe('Width, mm: one of the spec widthsMm (ladder / tray / basket / trunking), or the free reserved width (reservation).')
    .optional(),
  heightMm: z.number().describe('Reserved section height, mm (> 0), reservation only.').optional(),
  size: z
    .string()
    .describe(
      'Conduit trade size: one of the spec conduitSizes sizes (conduit); the duct bank configuration name of the spec ductBanks (duct_bank).',
    )
    .optional(),
  segregation: z
    .enum(SEGREGATION_CLASSES)
    .describe('Segregation class of an unpartitioned run; for a duct_bank the class of every way.')
    .optional(),
  barriers: z
    .array(z.number())
    .describe('Barrier positions across the width, mm from one side, strictly increasing: n barriers make n + 1 partitions.')
    .optional(),
  classes: z
    .array(z.enum(SEGREGATION_CLASSES))
    .describe('One segregation class per partition (barriers.length + 1); for a duct_bank one per way (rows x columns, row-major).')
    .optional(),
  from: z
    .object({
      point: z
        .union([looseVec3('Start point [x, y, z], mm.'), relativePointSchema])
        .describe(`Start point [x, y, z], mm, or a point relative to a target. ${RELATIVE_ENTRY_HINT}`)
        .optional(),
      direction: looseVec3('Direction the run leaves the start (checked against the first leg, 1 degree).').optional(),
      run: z
        .string()
        .describe(
          'Start on another run instead of a point: its id, with `at`. The branch gets a tee there (a cross when another branch already ends at the point); the host spec needs the tee / cross fitting.',
        )
        .optional(),
      end: z
        .enum(['start', 'end'])
        .describe(
          'With run instead of `at`: continue that run from its start or end with `legs` (the turn gets a bend of the spec; the run keeps its id and cable paths through its existing legs). Needs the same specId and type; segregation / widthMm, when given, must match the run.',
        )
        .optional(),
      at: z
        .number()
        .describe(
          'With run: distance from the start of that run along its centreline, mm (corner to corner, > 0), on a straight stretch clear of bends and reducers.',
        )
        .optional(),
      port: z
        .string()
        .describe(
          'Port id instead of point: "<equipment tag>:<nozzle mark>" (equipment_ports), "<equipment tag>:<port mark>" of a cableway (tray / ladder / basket / trunking) or conduit (conduit) service port (add_equipment_port; the run leaves along its direction), a tie-in id or "<pipe run>:start|end".',
        )
        .optional(),
    })
    .describe('Where the run starts: a point (with an optional direction) or a port.'),
  to: z
    .object({
      port: z
        .string()
        .describe(
          'Service port "<equipment tag>:<port mark>" of discipline cableway (tray, ladder, basket, trunking) or conduit (conduit) the run ends on.',
        ),
    })
    .describe(
      'Ends the run on an equipment cableway / conduit port: the last corner must be at the port position (ELC_PORT_MISMATCH otherwise).',
    )
    .optional(),
  legs: z.array(legSchema).describe('Legs from the start, in order; collinear legs are not merged.'),
  tiers: z
    .object({
      count: z.number().describe('Number of tiers (>= 1, integer).'),
      pitchMm: z.number().describe('Vertical distance between tiers, mm (> 0).'),
    })
    .describe('Stack the run in tiers: tier k is a separate run offset k x pitch along +Z (horizontal runs only).')
    .optional(),
  frame: z
    .string()
    .describe(
      'Coordinate frame from.point and the compass / vector directions (from.direction, legs) are given in: a frame id / name (define_coordinate_system, define_ship_frames, "map") or "world". Default: the active frame of set_active_coordinate_system, else world. Only axis-aligned frames (rotation a multiple of 90 degrees; ship signs allowed; map scale 1) are accepted; lengths stay mm; tiers stack along world +Z whatever the frame; alignment and off-axis frames are refused (ELC_FRAME_UNSUPPORTED). In the map frame points are map metres while leg lengths stay mm.',
    )
    .optional(),
});

type RawParams = z.infer<typeof routeParams>;
/** The params with the start point typed (a relative point is resolved before the route is made). */
type RouteParams = Omit<RawParams, 'from'> & { from: Omit<RawParams['from'], 'point'> & { point?: Vec3 | undefined } };

/**
 * @affects systems.electrical.runs[new ids] (one per tier) + derived read-only bodies per segment and bend
 * @invariant legs measure corner to corner; every turn gets a bend of the spec radius for its plane (horizontal / vertical); tiers are separate runs offset by the pitch along +Z
 * @failure unknown spec -> ELC_SPEC_UNKNOWN; type / width / size not in the spec, bad barriers / classes, zero leg, leg shorter than its bend tangents -> ELC_ROUTE_INVALID (duct bank: unknown configuration, wrong class count; reservation: no width / height); a turn without a bend radius or fitting -> ELC_NO_FITTING; tiers on a run with a vertical leg -> ELC_TIERS_UNSUPPORTED; non-mm document -> ELC_UNITS_UNSUPPORTED
 */
export const routeContainment = defineCommand({
  name: 'route_containment',
  description:
    'Route a cable containment run (ladder, tray, basket, trunking or conduit) from a start point along compass legs; a bend of the spec radius is placed at every turn ' +
    '(horizontal radius for turns in a horizontal plane, vertical radius otherwise; ELC_NO_FITTING when the spec has none). Width / size must be in the spec. ' +
    'type duct_bank routes a duct bank: size names a spec ductBanks configuration (rows x columns conduits in a concrete envelope), every conduit is one way (partition) with its own class from classes / segregation, its own graph edge and its own conduit fill; no tiers, reducers or tees. ' +
    'type reservation keeps free space (widthMm x heightMm, any size, segregation like a tray) that cables route through before trays are designed (see reserve_cableway). ' +
    'A leg may carry widthMm / size to change the section (a spec reducer is placed). Give segregation (one class) or barriers (positions across the width, mm) with classes (one per partition). from = { point, direction? } or { port: "<tag>:<mark>" } of an equipment nozzle, or { run, end } to continue a tray / ladder / basket / trunking / conduit run from its start or end (not a duct_bank or reservation: those start at a point or port) (the turn gets a spec bend inside that run), or { run, at } on a straight stretch of another run (not for duct_bank / reservation) (tee / cross; the branch needs the class of the host). A run that ends on another run, or two runs that meet end to end with different widths, are joined the same way (tee / cross / reducer, checked against the host spec). ' +
    'tiers = { count, pitchMm } adds runs above the first at the pitch (horizontal runs only). Derived bodies are read-only and show in render_view and check_clashes. Document must be in mm.',
  params: routeParams,
  run: (doc, raw): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'route_containment', 'ELC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const start = resolveStartPoint(doc, raw.frame, raw.from.point, { frame: 'ELC_FRAME_UNSUPPORTED', relative: 'ELC_RELATIVE_INVALID' });
    if ('error' in start) return refuse(doc, 'route_containment', start.code, start.error, [], ['from.point']);
    const given = (start.point === undefined ? raw : { ...raw, from: { ...raw.from, point: start.point } }) as unknown as Parameters<
      typeof routePlain
    >[1];
    const paths = given.frame === undefined ? [] : ['frame'];
    const frame = routeFrame(doc, given.frame);
    if ('error' in frame) return refuse(doc, 'route_containment', 'ELC_FRAME_UNSUPPORTED', frame.error, [], paths);
    if (frame.basis === null) return routePlain(doc, given);
    const framed = framedRoute(frame.basis, given);
    if (typeof framed === 'string') return refuse(doc, 'route_containment', 'ELC_FRAME_UNSUPPORTED', framed, [], paths);
    const result = routePlain(doc, framed.params);
    if (result.rejected === true) return result;
    return {
      ...result,
      summary: `${result.summary}${routeNote(frame.basis, framed.start)}`,
      data: { ...(result.data as object), ...routeData(frame.basis, framed.start) },
    };
  },
});

/** The service port a containment run of `type` may use: cableway for tray-like types, conduit for conduit; a reason string when it cannot. */
function containmentPort(doc: CadDocument, portId: string, type: ContainmentType): ReturnType<typeof resolveServicePort> | string {
  const port = resolveServicePort(doc, portId);
  if (port === null) return null;
  const wanted = type === 'conduit' ? 'conduit' : 'cableway';
  return port.discipline === wanted
    ? port
    : `port ${port.id} is a ${port.discipline} port: a ${type} run uses a ${wanted} port (add_equipment_port)`;
}

/** The start point and direction of `from`, or the reason it cannot be read; `portId` names the service port it starts on. */
function startOf(
  doc: CadDocument,
  from: { point?: readonly number[] | undefined; direction?: readonly number[] | undefined; port?: string | undefined },
  type: ContainmentType,
): { point: Vec3; direction?: Vec3; portId?: string } | string {
  if (from.port !== undefined) {
    const service = containmentPort(doc, from.port, type);
    if (typeof service === 'string') return service;
    if (service !== null) return { point: service.position, direction: service.direction, portId: service.recordId };
    const resolved = resolvePortId(doc, from.port);
    return resolved.ok ? { point: resolved.port.spec.position, direction: resolved.port.spec.direction } : resolved.message;
  }
  const point = from.point;
  if (point === undefined || point.length !== 3 || !point.every(Number.isFinite)) return 'from needs a point [x, y, z] or a port';
  const direction = from.direction;
  if (direction !== undefined && (direction.length !== 3 || !(len3(direction as Vec3) > 0)))
    return 'from.direction must be a non-zero [dx, dy, dz]';
  return {
    point: [point[0] as number, point[1] as number, point[2] as number],
    ...(direction === undefined ? {} : { direction: direction as Vec3 }),
  };
}

/** Distance (mm) within which the end of a run counts as on its service port. */
const PORT_TOLERANCE_MM = 1e-3;

/** The service port a run ends on (checked against its last corner), null when `to` is absent, or the refusal. */
function endPort(
  doc: CadDocument,
  to: { port: string } | undefined,
  type: ContainmentType,
  end: Vec3,
): { id: string } | null | { code: string; reason: string } {
  if (to === undefined) return null;
  const port = containmentPort(doc, to.port, type);
  if (typeof port === 'string') return { code: 'ELC_PORT_MISMATCH', reason: port };
  if (port === null)
    return { code: 'ELC_PORT_MISMATCH', reason: `no service port ${to.port} (add_equipment_port discipline cableway or conduit)` };
  if (len3([port.position[0] - end[0], port.position[1] - end[1], port.position[2] - end[2]]) > PORT_TOLERANCE_MM)
    return {
      code: 'ELC_PORT_MISMATCH',
      reason: `the run ends at ${JSON.stringify(end)}, not on port ${port.id} at ${JSON.stringify(port.position)}`,
    };
  return { id: port.recordId };
}

/** Why a duct bank / reservation cannot start from another run (they start at a point or port), or null. */
const standaloneProblem = (params: Pick<RouteParams, 'type' | 'from'>): string | null =>
  (params.type === 'duct_bank' || params.type === 'reservation') && params.from.run !== undefined
    ? `a ${params.type} starts at a point or port: it cannot start on or continue another run`
    : null;

/** The section part of the route summary: a conduit size / duct bank name, a reserved width x height, or the width, then the ways and classes. */
const sectionText = (params: Pick<RouteParams, 'size' | 'widthMm' | 'heightMm'>, ways: number | undefined): string => {
  const section =
    params.size !== undefined
      ? `size ${params.size}`
      : params.heightMm !== undefined
        ? `${params.widthMm} x ${params.heightMm} mm`
        : `${params.widthMm} mm`;
  return ways === undefined ? section : `${section}, ${ways} ways`;
};

const routePlain = (doc: CadDocument, params: RouteParams): CommandResult => {
  const fail = (code: string, reason: string, ids: string[] = [], paths: string[] = []): CommandResult =>
    refuse(doc, 'route_containment', code, reason, ids, paths);
  if (doc.units !== 'mm') return fail('ELC_UNITS_UNSUPPORTED', 'the document is not in mm');
  const standalone = standaloneProblem(params);
  if (standalone !== null) return fail('ELC_ROUTE_INVALID', standalone, [], ['from']);
  if (params.from.run !== undefined && params.from.end !== undefined) {
    if (params.from.at !== undefined)
      return fail('ELC_ROUTE_INVALID', 'give at (start a branch on the run) or end (continue the run), not both', [], ['from']);
    return extendRun(doc, { ...params, legs: runLegsOf(params.legs), runId: params.from.run, end: params.from.end });
  }
  const spec = getElectrical(doc).specs[params.specId];
  if (spec === undefined) return fail('ELC_SPEC_UNKNOWN', `no spec ${params.specId}`, [params.specId], ['specId']);
  const checked = checkRunInput(spec, params);
  if (!checked.ok) return fail(checked.code, checked.reason, [], ['type']);
  const legProblem = legSectionProblem(spec, params.type, params.legs, checked.barriers.length);
  if (legProblem !== null) return fail('ELC_ROUTE_INVALID', legProblem, [], ['legs']);
  const hosted = params.from.run !== undefined ? hostStart(getElectrical(doc), params.from.run, params.from.at ?? Number.NaN) : null;
  if (typeof hosted === 'string') return fail('ELC_ROUTE_INVALID', hosted, [], ['from']);
  const start: ReturnType<typeof startOf> = hosted === null ? startOf(doc, params.from, params.type) : { point: hosted.point };
  if (typeof start === 'string') return fail('ELC_ROUTE_INVALID', start, [], ['from']);
  const legs = runLegsOf(params.legs);
  const first = legs[0];
  if (first === undefined) return fail('ELC_ROUTE_INVALID', 'give at least one leg', [], ['legs']);
  if (start.direction !== undefined && angleBetweenDeg(unitVector(start.direction), legVector(first.direction)) > DIRECTION_TOLERANCE_DEG)
    return fail('ELC_ROUTE_INVALID', 'the first leg does not leave along the start direction', [], ['legs.0.direction']);
  const branch =
    hosted !== null && first !== undefined
      ? branchProblem(hosted, first.direction, { type: params.type, classes: checked.classes, barriers: checked.barriers })
      : null;
  if (branch !== null) return fail('ELC_ROUTE_INVALID', branch, [], ['from']);
  const tiers = tierProblem(spec, params, hosted !== null);
  if (tiers !== null) return fail(tiers.code, tiers.reason, [], [tiers.path]);
  const count = params.tiers === undefined ? 1 : params.tiers.count;
  const pitch = params.tiers === undefined ? 0 : params.tiers.pitchMm;
  const base: ContainmentRun = {
    id: nextId('crun'),
    specId: spec.id,
    type: params.type,
    ...(params.widthMm === undefined ? {} : { widthMm: params.widthMm }),
    ...(params.heightMm === undefined ? {} : { heightMm: params.heightMm }),
    ...(checked.ways === undefined ? {} : { ways: checked.ways }),
    ...(params.size === undefined ? {} : { size: params.size }),
    start: start.point,
    legs,
    barriers: checked.barriers,
    classes: checked.classes,
    ...('portId' in start && start.portId !== undefined ? { fromPortId: start.portId } : {}),
    entityIds: [],
  };
  const geometry = runGeometry(base, spec);
  if (!geometry.ok) return fail(geometry.code, geometry.reason, [], ['legs']);
  const ended = endPort(doc, params.to, params.type, geometry.points.at(-1) as Vec3);
  if (ended !== null && 'code' in ended) return fail(ended.code, ended.reason, [], ['to']);
  if (count > 1 && geometry.points.some((point, k) => k > 0 && point[2] !== (geometry.points[0] as Vec3)[2]))
    return fail('ELC_TIERS_UNSUPPORTED', 'a vertical leg cannot be stacked in tiers', [], ['tiers']);
  const { fromPortId: ignoredFrom, toPortId: ignoredTo, ...tierBase } = base;
  void ignoredFrom;
  void ignoredTo;
  const runs = Array.from(
    { length: count },
    (_, k): ContainmentRun =>
      k === 0
        ? { ...base, ...(ended === null ? {} : { toPortId: ended.id }), ...(params.tiers === undefined ? {} : { tier: 0 }) }
        : { ...tierBase, id: nextId('crun'), start: [base.start[0], base.start[1], base.start[2] + k * pitch], tierOf: base.id, tier: k },
  );
  const electrical = getElectrical(doc);
  let next: CadDocument = withElectrical(doc, {
    ...electrical,
    runs: { ...electrical.runs, ...Object.fromEntries(runs.map((run) => [run.id, run])) },
    runOrder: [...electrical.runOrder, ...runs.map((run) => run.id)],
  });
  const ids = new Set(runs.map((run) => run.id));
  const graph = buildGraph(getElectrical(next));
  const problem = newRunJunctionProblem(getElectrical(next), graph, ids);
  if (problem !== null) return fail('ELC_NO_FITTING', problem.reason, [...problem.runIds], ['from']);
  for (const run of runs) next = withRunEntities(next, run.id);
  const stored = runs.map((run) => getElectrical(next).runs[run.id] as ContainmentRun);
  const length = geometry.segments.reduce((sum, segment) => sum + segment.lengthMm, 0);
  return {
    document: next,
    summary:
      `Routed ${params.type} ${runs.map((run) => run.id).join(', ')} (spec ${spec.id}, ${sectionText(params, checked.ways)}, ${checked.classes.join('/')}): ` +
      `${geometry.segments.length} segment(s), ${geometry.bends.length} bend(s), ${geometry.reducers.length} reducer(s)${hosted === null ? '' : `, tee on ${hosted.host.id}`}, ${+length.toFixed(3)} mm corner to corner${count > 1 ? `, ${count} tiers at ${pitch} mm` : ''}.`,
    affected: [...runs.map((run) => run.id), ...stored.flatMap((run) => run.entityIds)],
    data: {
      runs: stored.map((run) => ({ id: run.id, tier: run.tier ?? null, entityIds: run.entityIds })),
      bends: geometry.bends.map((bend) => ({
        corner: bend.index,
        angleDeg: bend.angleDeg,
        plane: bend.plane,
        radiusMm: bend.radiusMm,
        tangentMm: bend.tangentMm,
      })),
      reducers: geometry.reducers.map((reducer) => ({ leg: reducer.index, lengthMm: reducer.lengthMm })),
      junctions: graph.junctions
        .filter((junction) => junction.runIds.some((id) => ids.has(id)))
        .map((junction) => ({ kind: junction.kind, hostRunId: junction.hostRunId, alongMm: junction.alongMm, runIds: junction.runIds })),
      lengthMm: length,
    },
  };
};
