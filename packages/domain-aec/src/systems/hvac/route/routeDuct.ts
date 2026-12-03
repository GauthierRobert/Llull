/** `route_duct` (HVC §4, FR-S3P-02): a duct run from an HVAC port, a point or another run along compass legs, with a spec elbow at every turn. */

import { RELATIVE_ENTRY_HINT, relativePointSchema, resolveStartPoint } from '../../coordinates/relativeEntry';
import { own } from '../../shared/own';
import { defineCommand, looseVec3, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { len3, sub3 } from '@lib/vec3';
import { angleBetweenDeg, COMPASS_NAMES, legVector, unitVector, type Compass } from '../../shared/linearRoute';
import { routeData, routeDirection, routeFrame, routeNote, routePoint, type RouteBasis } from '../../coordinates/routeFrame';
import { resolveServicePort } from '../../ports/model';
import { refuse } from '../codes';
import {
  DUCT_SHAPES,
  ELBOW_RADIUS_FACTOR_MAX,
  SYSTEM_TYPES,
  getHvac,
  withHvac,
  type DuctLeg,
  type DuctRun,
  type DuctStart,
  type DuctShape,
  type HvacSpec,
} from '../model';
import { defaultSystem, isSystemId, withSystem } from '../systemCommands';
import { withDuctEntities } from './derive';
import { ductGeometry, fittingOf, onStraight, pointAlong, type DuctGeometry } from './geometry';
import { sectionFromSize, sectionInSpec } from './sections';

/** First leg must leave the start direction within this angle, degrees (numerical tolerance). */
const DIRECTION_TOLERANCE_DEG = 1;
/** A run ending on a port must end on its position within this distance, mm (numerical tolerance). */
const PORT_TOLERANCE_MM = 1e-3;

const legSchema = z.object({
  direction: z
    .union([z.enum(COMPASS_NAMES), looseVec3('Direction vector [dx, dy, dz].')])
    .describe('Compass name ("+X", "-X", "+Y", "-Y", "+Z", "-Z") or a direction vector.'),
  length: z.number().describe('Leg length along the direction, mm, corner to corner (> 0).'),
});

/** The params with `from.point` / directions and the legs in world axes (a string is the refusal reason). */
function framedDuct<
  P extends {
    from: { point?: readonly (number | string)[] | undefined; direction?: readonly number[] | undefined };
    legs: readonly { direction: Compass | readonly number[] }[];
  },
>(basis: RouteBasis, params: P): P | string {
  const { point, direction } = params.from;
  let world: Vec3 | undefined;
  if (direction !== undefined && direction.length !== 3) return 'from.direction must be [dx, dy, dz]';
  if (point !== undefined) {
    if (point.length !== 3) return 'from.point must be [x, y, z]';
    const converted = routePoint(basis, [point[0] as number | string, point[1] as number, point[2] as number]);
    if (typeof converted === 'string') return converted;
    world = converted;
  }
  return {
    ...params,
    from: {
      ...params.from,
      ...(world === undefined ? {} : { point: world }),
      ...(direction === undefined ? {} : { direction: routeDirection(basis, direction as Vec3) }),
    },
    legs: params.legs.map((leg) => ({ ...leg, direction: routeDirection(basis, leg.direction) })),
  };
}

/** `params` with the start point replaced (a relative point resolved to the frame the command reads). */
const withStart = <P extends { from: object }>(params: P, point: number[] | undefined): P =>
  point === undefined ? params : { ...params, from: { ...params.from, point } };

type Fail = (code: string, reason: string, ids?: string[], paths?: string[]) => CommandResult;

interface Start {
  readonly point: Vec3;
  readonly direction?: Vec3;
  readonly from: DuctStart;
}

/** Start of a run on host run `runId` at `atMm`: a branch (tee / take-off row of the host shape) or, at the host end, an in-line continuation. */
function hostStart(doc: CadDocument, runId: string, atMm: number, systemId: string, shape: DuctShape, firstLeg: Vec3): Start | string {
  const hvac = getHvac(doc);
  const host = own(hvac.runs, runId);
  const spec = host === undefined ? undefined : own(hvac.specs, host.specId);
  if (host === undefined || spec === undefined) return `no duct run ${runId}`;
  if (host.systemId !== systemId) return `run ${runId} belongs to system ${host.systemId}, not ${systemId}`;
  const geometry = ductGeometry(host, spec);
  if (!geometry.ok) return `run ${runId} does not derive: ${geometry.reason}`;
  if (!(atMm > 0) || atMm > geometry.lengthMm + 1e-6) return `atMm must be in (0, ${+geometry.lengthMm.toFixed(3)}] on run ${runId}`;
  const at = pointAlong(geometry, atMm);
  if (atMm >= geometry.lengthMm - 1e-6) {
    if (angleBetweenDeg(at.direction, firstLeg) > DIRECTION_TOLERANCE_DEG)
      return `a continuation of run ${runId} leaves along its end direction: route the turn inside one run`;
    if (host.toPortId !== undefined || endTaken(doc, runId, geometry)) return `the end of run ${runId} is already connected`;
    if (host.shape !== shape && fittingOf(spec, ['transition'], host.shape) === undefined)
      return `spec ${spec.id} has no transition row for ${host.shape} ducts (shape change at the end of ${runId})`;
    return { point: at.point, from: { kind: 'run', runId, atMm: geometry.lengthMm } };
  }
  if (!onStraight(geometry, atMm)) return `atMm ${atMm} on run ${runId} is not on a straight stretch (clear of elbows)`;
  if (fittingOf(spec, ['tee', 'takeoff'], host.shape) === undefined)
    return `NO_FITTING:spec ${spec.id} has no tee / takeoff row for ${host.shape} ducts`;
  const across = angleBetweenDeg(at.direction, firstLeg);
  if (across < DIRECTION_TOLERANCE_DEG || across > 180 - DIRECTION_TOLERANCE_DEG)
    return `a branch cannot leave along its host run ${runId}`;
  return { point: at.point, from: { kind: 'run', runId, atMm } };
}

/** Whether the end of run `runId` already carries a terminal or a continuation. */
function endTaken(doc: CadDocument, runId: string, geometry: DuctGeometry): boolean {
  const hvac = getHvac(doc);
  const end = geometry.lengthMm - 1e-6;
  return (
    Object.values(hvac.terminals).some((terminal) => terminal.runId === runId && terminal.atMm >= end) ||
    Object.values(hvac.runs).some((run) => run.from.kind === 'run' && run.from.runId === runId && run.from.atMm >= end)
  );
}

function startOf(
  doc: CadDocument,
  from: { portId?: string | undefined; point?: readonly number[] | undefined; direction?: readonly number[] | undefined },
): Start | string {
  if (from.portId !== undefined) {
    const port = resolveServicePort(doc, from.portId);
    if (port === null) return `PORT:no service port ${from.portId} (add_equipment_port)`;
    if (port.discipline !== 'hvac') return `PORT:port ${from.portId} is a ${port.discipline} port, not hvac`;
    return { point: port.position, direction: port.direction, from: { kind: 'port', portId: port.id } };
  }
  const point = from.point;
  if (point === undefined || point.length !== 3 || !point.every(Number.isFinite)) return 'from needs portId, point [x, y, z] or run + atMm';
  const direction = from.direction;
  if (direction !== undefined && (direction.length !== 3 || !(len3(direction as Vec3) > 0)))
    return 'from.direction must be a non-zero [dx, dy, dz]';
  return {
    point: [point[0] as number, point[1] as number, point[2] as number],
    ...(direction === undefined ? {} : { direction: direction as Vec3 }),
    from: { kind: 'point' },
  };
}

/** A refusal for a start problem (`PORT:` / `NO_FITTING:` prefixes pick the code). */
function startRefusal(fail: Fail, problem: string): CommandResult {
  if (problem.startsWith('PORT:')) return fail('HVC_PORT_MISMATCH', problem.slice(5), [], ['from']);
  if (problem.startsWith('NO_FITTING:')) return fail('HVC_NO_FITTING', problem.slice(11), [], ['from']);
  return fail('HVC_ROUTE_INVALID', problem, [], ['from']);
}

function shapeProblem(spec: HvacSpec, shape: DuctShape): string | null {
  return spec.shapes.includes(shape) ? null : `spec ${spec.id} has no ${shape} ducts (shapes: ${spec.shapes.join(', ')})`;
}

/**
 * @affects systems.hvac.runs[new id] (+ systems.hvac.systems[systemId] when new) + derived read-only bodies per segment and elbow
 * @invariant legs measure corner to corner; every turn gets the spec elbow of the run shape; runs form a tree per system (a run starts on a port, a point or an existing run), so HVC_LOOP cannot arise
 * @failure unknown spec -> HVC_SPEC_UNKNOWN; shape / size not in the spec -> HVC_ROUTE_INVALID / HVC_SIZE_NOT_IN_SPEC; a covering row the spec lacks or a lining that fills the duct -> HVC_COVERING_INVALID; turn, branch or shape change without a spec row -> HVC_NO_FITTING; non-hvac port, first leg off the port direction, end off the `to` port -> HVC_PORT_MISMATCH; zero leg, leg shorter than its elbow tangents, bad start -> HVC_ROUTE_INVALID; non-mm document -> HVC_UNITS_UNSUPPORTED
 */
export const routeDuct = defineCommand({
  name: 'route_duct',
  description:
    'Route an HVAC duct run (round, rect or flat_oval) of a system along compass legs; every turn gets the spec elbow (elbow90 / elbow45 / elbow row of the shape; HVC_NO_FITTING without). ' +
    'from = { portId: "<equipment mark>:<port mark>" } of an HVAC service port (add_equipment_port), { point, direction? }, or { run, atMm } on another run of the system: a branch with the spec tee / takeoff (interior) or an in-line continuation (atMm = the run length; shape change needs a transition row). ' +
    'size = "auto" (size_ducts picks it from the terminal flows) or a spec size { diameterMm } | { widthMm, depthMm } | { majorMm, minorMm }. to = { portId } ends the run on a port. insulationId / liningId put a covering row of the spec on the run (see set_duct_covering). A new systemId creates the system (systemType, standard air; create_hvac_system for altitude / temperature). Document must be in mm.',
  params: z.object({
    systemId: z.string().describe('Air system id, e.g. "SA-1" (created when new).'),
    systemType: z.enum(SYSTEM_TYPES).describe('Type of a system created by this command; default supply.').optional(),
    specId: z.string().describe('HVAC spec id (import_hvac_spec).'),
    shape: z.enum(DUCT_SHAPES).describe('Duct shape; one the spec lists.'),
    size: z
      .union([
        z.literal('auto'),
        z.object({
          diameterMm: z.number().describe('Round diameter, mm.').optional(),
          widthMm: z.number().describe('Rectangular width (horizontal across), mm.').optional(),
          depthMm: z.number().describe('Rectangular depth, mm.').optional(),
          majorMm: z.number().describe('Flat-oval major axis, mm.').optional(),
          minorMm: z.number().describe('Flat-oval minor axis, mm.').optional(),
        }),
      ])
      .describe('"auto" or a spec size of the shape.'),
    from: z
      .object({
        portId: z.string().describe('HVAC service port "<equipment mark>:<port mark>".').optional(),
        point: z
          .union([z.array(z.union([z.number(), z.string()])), relativePointSchema])
          .describe(
            `Start point [x, y, z], mm, in \`frame\`; in a ship frame x may be a frame label such as "Fr40" (define_ship_frames). Or a point relative to a target. ${RELATIVE_ENTRY_HINT}`,
          )
          .optional(),
        direction: looseVec3('Direction the run leaves the point (checked against the first leg).').optional(),
        run: z.string().describe('Start on this run of the same system (with atMm).').optional(),
        atMm: z.number().describe('With run: distance from its start along the centreline, mm; its length = continue in line.').optional(),
      })
      .describe('Where the run starts.'),
    legs: z.array(legSchema).describe('Legs from the start, in order.'),
    to: z
      .object({ portId: z.string().describe('HVAC service port the run ends on.') })
      .describe('Port the run ends on.')
      .optional(),
    frame: z
      .string()
      .describe(
        'Coordinate frame from.point and the compass / vector leg and start directions are given in: a frame id / name (define_coordinate_system, define_ship_frames, "map") or "world". Default: the active frame of set_active_coordinate_system, else world. ' +
          'Only axis-aligned frames (rotation a multiple of 90 degrees; ship signs allowed; map scale 1) are accepted: "+X" is then the frame X axis in world, lengths stay mm. Alignment and off-axis frames are refused (HVC_FRAME_UNSUPPORTED). In the map frame points are map metres while leg lengths stay mm.',
      )
      .optional(),
    insulationId: z
      .string()
      .describe('Id of an insulation row of the spec (spec.coverings): the outer envelope grows by its thickness.')
      .optional(),
    liningId: z
      .string()
      .describe('Id of a lining row of the spec (spec.coverings): the free section shrinks by its thickness on every side.')
      .optional(),
    elbowRadiusFactor: z
      .number()
      .positive()
      .max(ELBOW_RADIUS_FACTOR_MAX)
      .describe(
        'Elbow centreline radius as a multiple of the duct dimension in the turn plane, for every turn of this run (overrides the spec row radiusFactor; the loss coefficient stays the spec row). Default: the spec row. Change later with set_duct_elbow_radius.',
      )
      .optional(),
  }),
  run: (doc, raw): CommandResult => {
    const fail: Fail = (code, reason, ids = [], paths = []) => refuse(doc, 'route_duct', code, reason, ids, paths);
    if (doc.units !== 'mm') return fail('HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const start0 = resolveStartPoint(doc, raw.frame, raw.from.point, { frame: 'HVC_FRAME_UNSUPPORTED', relative: 'HVC_RELATIVE_INVALID' });
    if ('error' in start0) return fail(start0.code, start0.error, [], ['from.point']);
    type Given = Omit<typeof raw, 'from'> & { from: Omit<typeof raw.from, 'point'> & { point?: readonly (number | string)[] | undefined } };
    const given = withStart(raw, start0.point) as unknown as Given;
    const framePaths = given.frame === undefined ? [] : ['frame'];
    const frame = routeFrame(doc, given.frame);
    if ('error' in frame) return fail('HVC_FRAME_UNSUPPORTED', frame.error, [], framePaths);
    const label = frame.basis === null ? given.from.point?.find((value) => typeof value === 'string') : undefined;
    if (label !== undefined)
      return fail(
        'HVC_FRAME_UNSUPPORTED',
        `"${label}" is a frame label: it needs a ship frame (define_ship_frames; pass frame or set it active)`,
        [],
        framePaths,
      );
    const framed = frame.basis === null ? given : framedDuct(frame.basis, given);
    if (typeof framed === 'string') return fail('HVC_FRAME_UNSUPPORTED', framed, [], framePaths);
    const params = framed;
    if (!isSystemId(params.systemId))
      return fail('HVC_SYSTEM_INVALID', 'the system id may hold letters, digits, dot, underscore, hyphen', [], ['systemId']);
    const hvac = getHvac(doc);
    const spec = own(hvac.specs, params.specId);
    if (spec === undefined) return fail('HVC_SPEC_UNKNOWN', `no spec ${params.specId}`, [params.specId], ['specId']);
    const shapeIssue = shapeProblem(spec, params.shape);
    if (shapeIssue !== null) return fail('HVC_ROUTE_INVALID', shapeIssue, [], ['shape']);
    const section = params.size === 'auto' ? 'auto' : sectionFromSize(params.shape, params.size);
    if (typeof section === 'string' && section !== 'auto') return fail('HVC_ROUTE_INVALID', section, [], ['size']);
    if (section !== 'auto' && !sectionInSpec(spec, section))
      return fail('HVC_SIZE_NOT_IN_SPEC', `size is not in spec ${spec.id}`, [], ['size']);
    const legs: DuctLeg[] = params.legs.map((leg) => ({ direction: leg.direction as DuctLeg['direction'], length: leg.length }));
    const first = legs[0];
    if (first === undefined) return fail('HVC_ROUTE_INVALID', 'give at least one leg', [], ['legs']);
    const start =
      params.from.run !== undefined
        ? hostStart(doc, params.from.run, params.from.atMm ?? Number.NaN, params.systemId, params.shape, legVector(first.direction))
        : startOf(doc, params.from as Parameters<typeof startOf>[1]);
    if (typeof start === 'string') return startRefusal(fail, start);
    if (start.direction !== undefined && angleBetweenDeg(unitVector(start.direction), legVector(first.direction)) > DIRECTION_TOLERANCE_DEG)
      return fail(
        start.from.kind === 'port' ? 'HVC_PORT_MISMATCH' : 'HVC_ROUTE_INVALID',
        'the first leg does not leave along the start direction',
        [],
        ['legs.0.direction'],
      );
    const run: DuctRun = {
      id: nextId('duct'),
      systemId: params.systemId,
      specId: spec.id,
      shape: params.shape,
      section,
      start: start.point,
      from: start.from,
      legs,
      entityIds: [],
      ...(params.insulationId === undefined ? {} : { insulationId: params.insulationId }),
      ...(params.liningId === undefined ? {} : { liningId: params.liningId }),
      ...(params.elbowRadiusFactor === undefined ? {} : { elbowRadiusFactor: params.elbowRadiusFactor }),
    };
    const geometry = ductGeometry(run, spec);
    if (!geometry.ok) return fail(geometry.code, geometry.reason, [], ['legs']);
    let toPortId: string | undefined;
    if (params.to !== undefined) {
      const port = resolveServicePort(doc, params.to.portId);
      if (port === null || port.discipline !== 'hvac')
        return fail('HVC_PORT_MISMATCH', `no hvac service port ${params.to.portId}`, [], ['to.portId']);
      if (len3(sub3(port.position, geometry.points.at(-1) as Vec3)) > PORT_TOLERANCE_MM)
        return fail(
          'HVC_PORT_MISMATCH',
          `the run ends at ${JSON.stringify(geometry.points.at(-1))}, not on port ${port.id} at ${JSON.stringify(port.position)}`,
          [],
          ['to'],
        );
      toPortId = port.id;
    }
    const created = own(hvac.systems, params.systemId) === undefined;
    const withSys = withSystem(doc, defaultSystem(params.systemId, params.systemType ?? 'supply'));
    const stored: DuctRun = toPortId === undefined ? run : { ...run, toPortId };
    const sliced = getHvac(withSys);
    let next = withHvac(withSys, { ...sliced, runs: { ...sliced.runs, [run.id]: stored }, runOrder: [...sliced.runOrder, run.id] });
    next = withDuctEntities(next, run.id);
    const entityIds = own(getHvac(next).runs, run.id)?.entityIds ?? [];
    return {
      document: next,
      summary:
        `Routed ${params.shape} duct ${run.id} in system ${params.systemId}${created ? ' (new supply system, standard air)' : ''} (spec ${spec.id}, ${section === 'auto' ? 'size auto' : 'sized'}): ` +
        `${geometry.segments.length} segment(s), ${geometry.elbows.length} elbow(s), ${+geometry.lengthMm.toFixed(3)} mm corner to corner${start.from.kind === 'run' ? `, from run ${start.from.runId} at ${+start.from.atMm.toFixed(3)} mm` : ''}.${routeNote(frame.basis, start.point)}`,
      affected: [run.id, ...entityIds],
      data: {
        runId: run.id,
        ...routeData(frame.basis, start.point),
        systemId: params.systemId,
        lengthMm: geometry.lengthMm,
        elbows: geometry.elbows.map((elbow) => ({
          corner: elbow.index,
          angleDeg: elbow.angleDeg,
          radiusMm: elbow.radiusMm,
          fitting: elbow.fitting.type,
        })),
        entityIds,
      },
    };
  },
});
