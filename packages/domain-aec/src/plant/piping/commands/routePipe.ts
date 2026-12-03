import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { changed } from '@core/commands/noop';
import type { Vec3 } from '@core/model/vectors';
import type { InlineComponent, PipeRun } from '@aec/plant/types';
import { nextId } from '@lib/id';
import { withRunEntities } from '../derive';
import { envelopeDiameter } from '../insulation';
import { buildPath, type PathOk } from '../legs';
import { unitVector } from '@aec/systems/shared/linearRoute';
import { getPiping, refuse, withPiping } from '../model';
import { deriveRun } from '../routeParts';
import { byRoute } from '../runSizes';
import { createSpecLookup, isMiss } from '../specLookup';
import { takeoffOf } from '../takeoff';
import { routeData, routeNote } from '../../../systems/coordinates/routeFrame';
import { framedPipe, withFrameNote } from './routeFrame';
import { relativeResolved } from './frameInputs';
import { MAX_MITRE_JOINTS, MAX_MITRE_RADIUS_MM, MIN_MITRE_JOINTS } from '../mitreBounds';
import { branchFromRun, branchOnRun } from './routeBranchStart';
import {
  buildInline,
  inlineAt,
  inlineFields,
  isResolved,
  legsInput,
  portOrPoint,
  resolveEndpoint,
  viaInput,
  type ResolvedEndpoint,
} from './routeInput';

type Closure = 'cap' | 'blindFlange' | 'spectacleBlind';
type Spectacle = 'open' | 'closed' | undefined;
const closureFlag = (closure: Closure | undefined, state: Spectacle): { cap?: true; blind?: true; spectacle?: 'open' | 'closed' } =>
  closure === undefined
    ? {}
    : closure === 'cap'
      ? { cap: true }
      : closure === 'blindFlange'
        ? { blind: true }
        : { spectacle: state ?? 'closed' };

function routedRun(
  id: string,
  lineId: string,
  params: {
    readonly angleToleranceDeg?: number | undefined;
    readonly bendRadius?: number | undefined;
    readonly turn?: 'mitre' | undefined;
    readonly mitreJoints?: number | undefined;
    readonly radiusMm?: number | undefined;
    readonly startClosure?: Closure | undefined;
    readonly endClosure?: Closure | undefined;
    readonly startState?: Spectacle;
    readonly endState?: Spectacle;
  },
  from: ResolvedEndpoint,
  to: ResolvedEndpoint | undefined,
  path: PathOk,
  inline: readonly InlineComponent[],
): PipeRun {
  return {
    id,
    lineId,
    start: {
      point: path.points[0] as Vec3,
      ...(from.end.direction === undefined ? {} : { direction: from.end.direction }),
      ...(from.ref === undefined ? {} : { ref: from.ref }),
      ...closureFlag(params.startClosure, params.startState),
    },
    end: {
      point: path.points.at(-1) as Vec3,
      ...(to?.end.direction === undefined ? {} : { direction: to.end.direction }),
      ...(to?.ref === undefined ? {} : { ref: to.ref }),
      ...closureFlag(params.endClosure, params.endState),
    },
    pis: path.points.slice(1, -1),
    ...(path.legSlopes.some((slope) => slope !== null) ? { legSlopes: path.legSlopes } : {}),
    ...(params.angleToleranceDeg === undefined ? {} : { angleToleranceDeg: params.angleToleranceDeg }),
    ...(params.bendRadius === undefined ? {} : { bendRadiusMm: params.bendRadius }),
    ...(params.turn === 'mitre' && params.mitreJoints !== undefined
      ? { mitre: { joints: params.mitreJoints, ...(params.radiusMm === undefined ? {} : { radiusMm: params.radiusMm }) } }
      : {}),
    ...(inline.length === 0 ? {} : { inline }),
  };
}

/** The refusal of a closure that cannot be placed (a branch start, or a port end), or undefined: only an open end can be closed. */
function closureProblem(
  doc: CadDocument,
  params: {
    from: object;
    to?: object | undefined;
    startClosure?: Closure | undefined;
    endClosure?: Closure | undefined;
    startState?: Spectacle;
    endState?: Spectacle;
  },
  lineId: string,
): CommandResult | undefined {
  const refuseAt = (message: string, path: string): CommandResult =>
    refuse(doc, 'route_pipe', 'RTE_CAP_INVALID', message, [lineId], [path]);
  for (const side of ['start', 'end'] as const)
    if (params[`${side}State`] !== undefined && params[`${side}Closure`] !== 'spectacleBlind')
      return refuseAt(`${side}State is only for ${side}Closure "spectacleBlind"`, `${side}State`);
  if (params.startClosure === undefined && params.endClosure === undefined) return undefined;
  if ('onRun' in params.from)
    return refuseAt(
      'closures are not placed while branching: route the branch, then set_run_end_cap on data.runId',
      params.startClosure === undefined ? 'endClosure' : 'startClosure',
    );
  const port = (endpoint: object | undefined): string | undefined =>
    endpoint !== undefined && 'portId' in endpoint ? String((endpoint as { portId: unknown }).portId) : undefined;
  if (params.startClosure !== undefined && port(params.from) !== undefined)
    return refuseAt(`the start is a port (${port(params.from)}): only an open end can be closed`, 'startClosure');
  if (params.endClosure !== undefined && port(params.to) !== undefined)
    return refuseAt(`the end is a port (${port(params.to)}): only an open end can be closed`, 'endClosure');
  return undefined;
}

/** The refusal of a request whose closures or mitred turns are inconsistent (closures first), or undefined. */
function requestProblem(
  doc: CadDocument,
  params: Parameters<typeof closureProblem>[1] & Parameters<typeof mitreProblem>[1],
  lineId: string,
): CommandResult | undefined {
  return closureProblem(doc, params, lineId) ?? mitreProblem(doc, params, lineId);
}

/** The refusal of an inconsistent mitre request (RTE_MITRE_INVALID), or undefined. */
function mitreProblem(
  doc: CadDocument,
  params: {
    from: object;
    turn?: 'mitre' | undefined;
    mitreJoints?: number | undefined;
    radiusMm?: number | undefined;
    bendRadius?: number | undefined;
  },
  lineId: string,
): CommandResult | undefined {
  const refuseAt = (message: string, path: string): CommandResult =>
    refuse(doc, 'route_pipe', 'RTE_MITRE_INVALID', message, [lineId], [path]);
  if (params.turn === undefined)
    return params.mitreJoints !== undefined || params.radiusMm !== undefined
      ? refuseAt('mitreJoints and radiusMm are only for turn "mitre"', params.mitreJoints !== undefined ? 'mitreJoints' : 'radiusMm')
      : undefined;
  if (params.mitreJoints === undefined)
    return refuseAt('turn "mitre" needs mitreJoints (the number of cuts of each mitred turn)', 'mitreJoints');
  if (params.bendRadius !== undefined)
    return refuseAt('turn "mitre" and bendRadius are two ways to make a turn: give one (radiusMm is the mitre radius)', 'bendRadius');
  if ('onRun' in params.from)
    return refuseAt('mitred turns are not available on a branch start: route the branch with the spec elbows', 'turn');
  return undefined;
}

/**
 * @affects creates 1 pipe run (plant.piping) and its derived, read-only part entities `<runId>/<kind>-<k>` (pipe pieces, elbows, flanges, gaskets,
 *   valves, reducers)
 * @invariant stored = the points of intersection and the inline components only; parts, cut lengths and joints are derived from the line's spec;
 *   a straight closing leg is appended when the target port is on its axis; consecutive collinear legs merge; weld gap default 0 (data.weldGap)
 * @failure from.onRun: the add_branch refusals (RTE_UNKNOWN_RUN, RTE_BRANCH_NO_TABLE_ROW, RTE_BRANCH_ON_FITTING, RTE_NO_FITTING_FOR_ANGLE ...); unknown line / port, port in use, size / rating / facing / end-type mismatch, port direction, closing leg, zero leg, angle with no
 *   spec elbow, leg too short, an inline component that does not fit, missing spec component -> RTE_* refusal, document unchanged
 */
function relativeFramed<P extends Parameters<typeof framedPipe>[1]>(doc: CadDocument, raw: P): ReturnType<typeof framedPipe<P>> {
  const relative = relativeResolved(doc, 'route_pipe', raw, () => raw.frame);
  return 'document' in relative ? relative : framedPipe(doc, relative.params);
}

export const routePipe = defineCommand({
  name: 'route_pipe',
  description:
    'Route a pipe line by compass legs from a start port, spec-driven: every turn gets the elbow of the line spec (angle within the spec ' +
    'tolerance, catalogue centre-to-end, never a formula), a flanged (FL) port gets a flange (weld neck, socket-weld or threaded as the spec pipe asks) + gasket + bolt set, and every straight ' +
    'piece gets its cut length (leg length minus the centre-to-ends, flange sets and weld gaps at its ends; on a socket-weld spec (plain-end pipe, SW fittings) the pipe goes ' +
    'socketDepth - 1.6 mm gap into each socket, on a threaded spec threadEngagement into each fitting, so those cuts are longer; a SW or SC tie-in takes the depth of the spec own socket fittings). ' +
    'A turn no spec angle fits is a trimmed 90 elbow (spec elbowAngles.trimmedAllowed, turns up to 90 deg) or, with bendRadius or the spec bendRadiusD, a pipe bend ' +
    '(butt-weld pipe, R tan(turn/2) tangents), both flagged RTE_NONSTANDARD_FITTING; turn "mitre" with mitreJoints (cuts) and radiusMm makes EVERY turn a mitred bend of straight segments (end segments R tan(turn / (2 cuts)), interior twice that; the cuts are welds, counted in piping_takeoff counts.mitreWelds), also flagged RTE_NONSTANDARD_FITTING (reviewer). Lengths in document units (mm; the ' +
    'document must be in mm). from/to: { portId } (tie-in id from add_tie_in_point, "<tag>:<mark>" of an equipment nozzle such as "V-101:N1" ' +
    'from add_nozzle / equipment_ports, or "<runId>:start|end" to continue a run) or an open { point, direction? }. legs: [{ direction ' +
    '"+X"|"-X"|"+Y"|"-Y"|"+Z"|"-Z" or [dx,dy,dz], length }] from the start; the first leg must leave along the start port direction (within ' +
    'the tolerance). A SLOPED leg gives planLength (its horizontal length) and slope { value, unit percent|ratio|deg, fall } instead of length, along a ' +
    'horizontal direction: it falls (or rises) by planLength x s, so a 1 % fall over 8000 is 80 mm lower and 8000.39999 long; the elbow after it turns by ' +
    'the real angle (89.427 degrees into a vertical leg) and is the standard 90 elbow within the spec tolerance; a sloped first / last leg is judged on its ' +
    'plan direction against the port; the declared slope is stored per leg (check_piping RTE_ADVERSE_SLOPE / RTE_POCKET) and sloped legs report planLengthMm, ' +
    'dropMm (positive = descends along the flow) and slopeDeg in data.legs. via: extra points of intersection after the legs. When `to` is a port, a straight closing leg to it is added if the last point ' +
    'is on its axis (the last leg may omit length to run straight to it). inline: [{ type (valve, reducerConcentric or reducerEccentric), at: { leg, centreDistance }, ' +
    'dn2 (reducers), tag, stemDirection (valves), flat "top" | "bottom" or flatDirection (eccentric reducers) }] places valves and reducers while routing (leg = index in data.legs, the closing leg included); a reducer is how ' +
    'the run meets a `to` port of another size; an eccentric reducer moves the smaller axis toward its flat side by (OD big - OD small) / 2 and the leg after it must take that offset up (RTE_ECCENTRIC_OFFSET). Add them later with insert_inline_component. Open-end directions are normalised (zero is refused). ' +
    'Returns the run id (affected[0]); data = { runId, lineId, lineNumber, pis, closingLeg, mergedPoints, portDeviationDeg, legs (index, direction, lengthMm, ' +
    'cutLengthsMm, planLengthMm / dropMm / slopeDeg on sloped legs), turns (turnDeg, nominalDeg, deviationDeg, centreToEnd, fitting, kind standard | trimmed | bend | mitre; a mitre also mitreJoints and segmentLengthsMm), insulation, ' +
    'envelopeDiameterMm (OD + 2 x the line insulation, null without), counts, pipePieces (id, leg, cutLengthMm), totalPipeMm, ' +
    'centrelineLengthMm, studs, warnings (RTE_WELD_SPACING, RTE_FITTING_TO_FITTING, RTE_NONSTANDARD_FITTING, RTE_ECCENTRIC_OFFSET), unverified, unverifiedReasons, partIds, inlineIds, dn (start, end), spec, ' +
    'angleTolerance, weldGap, weldSpacing, pipe }; parts and joints are listed by piping_takeoff. A spec that is not ' +
    'approved or has non-grade-A rows reports unverified. Refusals: RTE_UNITS_UNSUPPORTED, RTE_UNKNOWN_LINE, RTE_UNKNOWN_PORT, RTE_PORT_IN_USE, RTE_SLOPE_INVALID (slope on a vertical leg, no planLength, over 100 %), ' +
    'RTE_INVALID_PORT (zero open-end direction), RTE_SIZE_MISMATCH (also a reducer without dn2), RTE_RATING_MISMATCH, RTE_FACING_MISMATCH, ' +
    'RTE_MITRE_INVALID (turn "mitre" without mitreJoints or with bendRadius, no radius, a cut over 45 degrees, radius below one outside diameter, non butt-weld pipe), RTE_NO_CONNECTION_RULE (an end type the spec pipe does not take: BE pipe BW, PE pipe SW, THD pipe SC), RTE_ECCENTRIC_INVALID, RTE_ECCENTRIC_OFFSET, RTE_PORT_DIRECTION, RTE_CLOSING_LEG_IMPOSSIBLE (detail.offset), RTE_ZERO_LEG, RTE_NO_FITTING_FOR_ANGLE ' +
    '(detail.anglesDeg, trimmedAllowed, bendRadiusD; also a bend tighter than one outside diameter), RTE_SEGMENT_TOO_SHORT (detail.cutLengthMm), RTE_INLINE_DOES_NOT_FIT, RTE_SPEC_UNKNOWN, RTE_SPEC_NO_COMPONENT, ' +
    'RTE_SPEC_AMBIGUOUS. Next: piping_takeoff for the cut list; check_piping; add_branch / insert_inline_component; delete_pipe_run to redo.',
  params: z.object({
    lineId: z.string().describe('Pipe line id (affected[0] of create_pipeline).'),
    from: z
      .union([portOrPoint, z.object({ onRun: branchOnRun.describe('Branch off the run runId at the point or leg position `at`.') })])
      .describe(
        'Start: { portId }, an open { point, direction? }, or { onRun: { runId, at } } to BRANCH off an existing run in this one call (the tee / olet / stub-in of the header spec branch table is created as by add_branch; the new run is the branch run, at the line DN; the first leg must leave perpendicular to the header; inline and bendRadius are not available there).',
      ),
    to: portOrPoint.optional().describe('End: { portId } (a closing leg is added) or an open { point }. Omit to end at the last leg.'),
    legs: legsInput,
    via: viaInput,
    bendRadius: z
      .number()
      .positive()
      .optional()
      .describe(
        'Pipe bends: centreline radius in mm (for example 5 x the outside diameter) of the bend each turn that no spec elbow angle fits becomes, instead of a trimmed elbow. Butt-weld pipe only; the bend is flagged RTE_NONSTANDARD_FITTING. Omit to use the spec (trimmedAllowed / bendRadiusD).',
      ),
    turn: z
      .enum(['mitre'])
      .optional()
      .describe(
        'Make every turn of the run a MITRED bend (straight pipe segments cut and welded, S3P-M11) instead of a spec elbow: give mitreJoints (cuts) and, unless the spec has bendRadiusD, radiusMm. Butt-weld pipe only; each mitred turn raises RTE_NONSTANDARD_FITTING (the pressure design of mitres is code-specific: a qualified reviewer accepts it). Omit for the usual spec elbows.',
      ),
    mitreJoints: z
      .number()
      .int()
      .min(MIN_MITRE_JOINTS)
      .max(MAX_MITRE_JOINTS)
      .optional()
      .describe(
        `Only with turn "mitre": the number of cuts of each mitred turn (segments = cuts + 1), ${MIN_MITRE_JOINTS} to ${MAX_MITRE_JOINTS}; no cut may deflect more than 45 degrees (turn / cuts). 3 cuts turn 90 degrees as 4 segments of 30 degrees per cut.`,
      ),
    radiusMm: z
      .number()
      .positive()
      .max(MAX_MITRE_RADIUS_MM)
      .optional()
      .describe(
        'Only with turn "mitre": the effective (centreline) radius of each mitred turn in mm; the tangent length is R tan(turn / 2), the end segments R tan(turn / (2 cuts)), the interior ones twice that. Default: the spec bendRadiusD x the pipe OD; none of either is refused (RTE_MITRE_INVALID).',
      ),
    angleToleranceDeg: z
      .number()
      .positive()
      .max(22.5)
      .optional()
      .describe('Overrides the spec tolerance for port directions and elbow angles, degrees, 22.5 at most (named in the result).'),
    startClosure: z
      .enum(['cap', 'blindFlange', 'spectacleBlind'])
      .optional()
      .describe(
        'Close the START of the run in this call, as set_run_end_cap would afterwards: "cap" (the spec cap row at the run size), "blindFlange" (flange set + spec flangeBlind row) or "spectacleBlind" (flange set + gasket + the spec spectacleBlind plate row, a user-imported figure-8 blind; state per startState). Only an open start ({ point }); a port start is refused (RTE_CAP_INVALID). The run start point is the closed end.',
      ),
    startState: z
      .enum(['open', 'closed'])
      .optional()
      .describe('Only with startClosure "spectacleBlind": "closed" (default) = the solid disc is in the line, "open" = the open ring is.'),
    endState: z
      .enum(['open', 'closed'])
      .optional()
      .describe('Only with endClosure "spectacleBlind": "closed" (default) or "open" (see startState).'),
    endClosure: z
      .enum(['cap', 'blindFlange', 'spectacleBlind'])
      .optional()
      .describe(
        'Close the END of the run in this call (same closures as startClosure). Only without `to`, or with an open `to` { point }; a port end is refused (RTE_CAP_INVALID). The last point is the closed end: the spec closure takes its length out of the last leg (RTE_SPEC_NO_COMPONENT when the spec has no such row).',
      ),
    frame: z
      .string()
      .describe(
        'Coordinate frame the points and compass directions are given in: a frame id / name (define_coordinate_system, define_ship_frames, "map") or "world". Default: the active frame of set_active_coordinate_system, else world. ' +
          'Only axis-aligned frames (rotation a multiple of 90 degrees; ship signs allowed; map scale 1) are accepted: "+X" then means the frame X axis in world, vectors are rotated the same way, lengths stay mm, slope fall stays physical (descends in world, also in a frame with z down); from.onRun.at.point and via / to points are read in the frame, { leg, distance } is frame independent, flat top / bottom stay world +Z / -Z. ' +
          'Alignment and off-axis frames are refused (RTE_FRAME_UNSUPPORTED). In the map frame points are map metres while leg lengths stay mm.',
      )
      .optional(),
    inline: z
      .array(z.object({ ...inlineFields, at: inlineAt.describe('Where the centre sits: { leg, centreDistance }.') }))
      .optional()
      .describe('Valves and concentric reducers placed while routing (see insert_inline_component for the rules).'),
  }),
  run: (doc, rawGiven, ctx): CommandResult => {
    const framing = relativeFramed(doc, rawGiven);
    if ('document' in framing) return framing;
    const { basis } = framing;
    const params = framing.params;
    const piping = getPiping(doc);
    const line = piping.lines[params.lineId];
    if (line === undefined) return refuse(doc, 'route_pipe', 'RTE_UNKNOWN_LINE', `no pipe line "${params.lineId}"`, [], ['lineId']);
    const requestRefused = requestProblem(doc, params, line.id);
    if (requestRefused !== undefined) return requestRefused;
    if ('onRun' in params.from) {
      const branched = branchFromRun(doc, params, params.from.onRun, line.dn, ctx);
      return withFrameNote(branched, basis);
    }
    const lookup = createSpecLookup(doc, line.spec);
    if (isMiss(lookup)) return refuse(doc, 'route_pipe', lookup.miss, lookup.detail, [line.id, ...lookup.ids], ['lineId']);
    const from = resolveEndpoint(doc, 'route_pipe', line, line.dn, params.from, 'from');
    if (!isResolved(from)) return from;
    const to = params.to === undefined ? undefined : resolveEndpoint(doc, 'route_pipe', line, null, params.to, 'to');
    if (to !== undefined && !isResolved(to)) return to;
    // The run ends at the size of its last reducer (the line size without one): the end port must have it.
    const reducers = (params.inline ?? [])
      .filter((item) => item.type.startsWith('reducer') && item.dn2 !== undefined)
      .sort((a, b) =>
        byRoute({ leg: a.at.leg, centreDistance: a.at.centreDistance }, { leg: b.at.leg, centreDistance: b.at.centreDistance }),
      );
    const endSize = reducers.at(-1)?.dn2 ?? line.dn;
    if (to?.dn !== undefined && to.dn !== endSize)
      return refuse(
        doc,
        'route_pipe',
        'RTE_SIZE_MISMATCH',
        `port ${to.portId} is DN${to.dn}, line ${line.id} is DN${endSize}${reducers.length === 0 ? '' : ' after its reducers'}`,
        [to.portId ?? '', line.id],
        ['to.portId'],
      );
    const tolerance = params.angleToleranceDeg ?? lookup.elbowAngles().toleranceDeg;
    const path = buildPath(from.end, to?.end, params.legs ?? [], (params.via ?? []) as Vec3[], tolerance);
    if (!path.ok) return refuse(doc, 'route_pipe', path.code, path.message, [line.id], path.paths, path.detail);
    const inline: InlineComponent[] = [];
    for (const [index, item] of (params.inline ?? []).entries()) {
      const [a, b] = [path.points[item.at.leg], path.points[item.at.leg + 1]];
      if (a === undefined || b === undefined)
        return refuse(
          doc,
          'route_pipe',
          'RTE_INLINE_DOES_NOT_FIT',
          `inline.${index} names leg ${item.at.leg}, but the route has ${path.legs.length} leg(s)`,
          [line.id],
          [`inline.${index}.at.leg`],
        );
      const built = buildInline(doc, 'route_pipe', item, item.at, unitVector([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), `inline.${index}`);
      if ('document' in built) return built;
      inline.push(built);
    }
    const id = nextId('run');
    const run = routedRun(id, line.id, params, from, to, path, inline);
    const stored = withPiping(doc, { ...piping, runs: { ...piping.runs, [id]: run }, runOrder: [...piping.runOrder, id] });
    const derived = deriveRun(stored, run);
    if (!derived.ok) return refuse(doc, 'route_pipe', derived.code, derived.message, [...derived.ids], [...derived.paths], derived.detail);
    const takeoff = takeoffOf([{ runId: id, derivation: derived }]);
    const worst = derived.turns.reduce((max, turn) => Math.max(max, turn.deviationDeg), 0);
    return {
      ...changed(
        withRunEntities(stored, id),
        `route_pipe: run ${id} on line ${line.lineNumber}: ${path.legs.length} leg(s)${path.closingLeg === null ? '' : ` (closing leg ${String(path.closingLeg.direction)} ${+path.closingLeg.length.toFixed(3)} mm)`}, ` +
          `${derived.turns.length} elbow(s) (max deviation ${+worst.toFixed(4)} deg, tolerance ${derived.angleTolerance.valueDeg} deg ${derived.angleTolerance.source}), ` +
          `${inline.length === 0 ? '' : `${inline.length} inline component(s), `}${takeoff.pipePieces.length} pipe piece(s) totalling ${takeoff.totalPipeMm} mm, centreline ${takeoff.centrelineLengthMm} mm, ` +
          `${derived.warnings.length} warning(s)${derived.unverified ? `; unverified: ${derived.unverifiedReasons.join('; ')}` : ''}.${routeNote(basis, path.points[0] as Vec3)}`,
        [id],
      ),
      data: {
        runId: id,
        ...routeData(basis, path.points[0] as Vec3),
        lineId: line.id,
        lineNumber: line.lineNumber,
        pis: run.pis,
        closingLeg: path.closingLeg,
        mergedPoints: path.merged,
        portDeviationDeg: { start: path.startDeviationDeg, end: path.endDeviationDeg },
        // Compact on purpose (a mutating step's data over 4000 characters is dropped from build_project reports): parts and joints are in piping_takeoff.
        legs: takeoff.legs.map((leg) => ({
          index: leg.index,
          direction: leg.direction,
          lengthMm: leg.lengthMm,
          cutLengthsMm: leg.cutLengthsMm,
          ...(leg.dropMm === undefined ? {} : { planLengthMm: leg.planLengthMm, dropMm: leg.dropMm, slopeDeg: leg.slopeDeg }),
        })),
        turns: takeoff.turns.map((turn) => ({
          index: turn.index,
          turnDeg: turn.turnDeg,
          nominalDeg: turn.nominalDeg,
          deviationDeg: turn.deviationDeg,
          centreToEnd: turn.centreToEnd,
          fitting: turn.typeKey,
          kind: turn.kind,
          ...(turn.mitreJoints === undefined ? {} : { mitreJoints: turn.mitreJoints, segmentLengthsMm: turn.segmentLengthsMm }),
        })),
        counts: takeoff.counts,
        pipePieces: takeoff.pipePieces.map((piece) => ({ id: piece.id, leg: piece.leg, cutLengthMm: piece.cutLengthMm })),
        totalPipeMm: takeoff.totalPipeMm,
        centrelineLengthMm: takeoff.centrelineLengthMm,
        studs: takeoff.studs,
        warnings: takeoff.warnings,
        unverified: takeoff.unverified,
        unverifiedReasons: takeoff.unverifiedReasons,
        insulation: line.insulation ?? null,
        envelopeDiameterMm: line.insulation === undefined ? null : envelopeDiameter(derived.pipe.outsideDiameterMm, line.insulation),
        partIds: derived.parts.map((part) => part.id),
        inlineIds: inline.map((item) => item.id),
        dn: derived.dn,
        closures: {
          start: params.startClosure ?? null,
          end: params.endClosure ?? null,
          ...(params.startClosure === 'spectacleBlind' ? { startState: params.startState ?? 'closed' } : {}),
          ...(params.endClosure === 'spectacleBlind' ? { endState: params.endState ?? 'closed' } : {}),
        },
        spec: derived.spec,
        angleTolerance: derived.angleTolerance,
        weldGap: derived.weldGap,
        weldSpacing: derived.weldSpacing,
        pipe: derived.pipe,
      },
    };
  },
});
