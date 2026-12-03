/** Inputs shared by the commands that lay a run out from compass legs (`route_pipe`, `add_branch`): endpoints, legs, inline components. */

import { relativeVec3 } from '@aec/systems/coordinates/relativeEntry';
import { vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { InlineComponent, PortRef } from '@aec/plant/types';
import { nextId } from '@lib/id';
import type { PathEnd } from '../legs';
import { COMPASS_NAMES, unitVector } from '@aec/systems/shared/linearRoute';
import { refuse } from '../model';
import { portOccupant, resolvePortId } from '../ports';
import { resolveFlat } from '../eccentric';
import { FLANGED_JOINT, INSTRUMENT } from '../routeFlangedInline';
import { defaultStem, INLINE_COMPONENT_TYPES } from '../routeInline';
import { SPECTACLE_BLIND } from '../spectacleRow';
import { isStraight } from '../routeStraight';
import { isValve } from '../runSizes';

export const portOrPoint = z.union([
  z.object({ portId: z.string().min(1).describe('Port id: a tie-in id, "<tag>:<mark>" of an equipment nozzle, or "<runId>:start|end".') }),
  z.object({
    point: relativeVec3('Open end [x, y, z], document units (mm).'),
    direction: vec3('Direction the pipe leaves (start) or arrives along reversed (end) [dx, dy, dz]; optional.').optional(),
  }),
]);

export type Endpoint = z.infer<typeof portOrPoint>;

/** A declared slope (`route_pipe` legs, `create_pipeline`, `update_pipeline`). */
export const slopeInput = z.object({
  value: z
    .number()
    .positive()
    .describe('Slope size, > 0: percent of the plan length (1 = 1 %), a ratio (0.01) or degrees, per unit. At most 45 degrees (100 %).'),
  unit: z.enum(['percent', 'ratio', 'deg']).describe('"percent" (1 = 1 %), "ratio" (drop / plan length, 0.01) or "deg".'),
  fall: z.boolean().describe('true = the pipe descends along the flow (a drain); false = it rises along the flow.'),
});

export const legsInput = z
  .array(
    z.object({
      direction: z
        .union([z.enum(COMPASS_NAMES), vec3('Direction vector [dx, dy, dz]; normalised.')])
        .describe('"+X", "-X", "+Y", "-Y", "+Z", "-Z" or a vector.'),
      length: z
        .number()
        .optional()
        .describe('Length along the direction, document units, > 0. May be omitted on the last leg when `to` is a port.'),
      planLength: z
        .number()
        .optional()
        .describe(
          'Sloped leg: the HORIZONTAL length, document units, > 0 (give it with slope and without length). The leg runs along the horizontal direction ' +
            'and falls / rises by slope: drop = planLength x s, length = planLength x sqrt(1 + s^2) (1 % over 8000: drop 80, length 8000.39999).',
        ),
      slope: slopeInput
        .optional()
        .describe(
          'Slope of this leg (needs planLength; the direction must be horizontal, a compass +X..-Y or a horizontal vector). The following elbow ' +
            'turns by the real angle (89.427 degrees for a 1 % leg into a vertical one), which is a standard 90 elbow within the spec tolerance.',
        ),
    }),
  )
  .optional()
  .describe('Legs from the start point, in order.');

export const viaInput = z
  .array(relativeVec3('Point of intersection [x, y, z].'))
  .optional()
  .describe('Points of intersection added after the legs.');

/** Fields that describe one inline component, shared by `route_pipe.inline` and `insert_inline_component`. */
export const inlineFields = {
  type: z
    .enum(INLINE_COMPONENT_TYPES)
    .describe(
      'Catalogue type: a valve (valveGate, valveGlobe, valveCheck, valveBall, valveButterfly, valvePlug), reducerConcentric, reducerEccentric (needs flat or flatDirection), swage (a swage nipple, placed like a concentric reducer; needs dn2), coupling or union (one straight part of the row length; no dn2), flangedJoint (a mid-line flange - gasket - flange joint from the spec flange set; nothing else to give), instrument (a flow element, orifice assembly or similar body: needs lengthMm; its ends are flanged by default, with a flange set from the spec on each face as a flanged valve), spectacleBlind (a figure-8 blind between two flanges: flange - gasket - plate - gasket - flange; takes state open | closed, default closed). Coupling, union, swage and spectacleBlind need a catalogue row of that type (imported: the bundled catalogue has none; a spectacleBlind row gives thickness, discDiameterClosed, discDiameterOpen, webLength and optionally handleLength; RTE_SPEC_NO_COMPONENT when the spec has none).',
    ),
  tag: z.string().min(1).optional().describe('Instrument / equipment tag, e.g. "XV-1001".'),
  lengthMm: z
    .number()
    .positive()
    .optional()
    .describe(
      'Instruments only (required): face-to-face length of the instrument body, mm (project data from the vendor drawing, not a spec row).',
    ),
  endType: z
    .enum(['FL', 'BW'])
    .optional()
    .describe('Instruments only: FL (default) = flanged, a flange set from the spec on each face; BW = butt welded to the pipe.'),
  state: z
    .enum(['open', 'closed'])
    .optional()
    .describe(
      'Spectacle blinds only: "closed" (default) = the solid disc is in the line, "open" = the open ring is (flow passes). Stored with the component.',
    ),
  dn2: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Reducers and swages only: the outlet size DN the run continues at (the inlet is the run size at that point). Valves, couplings, unions: omit.',
    ),
  stemDirection: vec3(
    'Valves: direction from the valve centre toward the handwheel [dx, dy, dz]; normalised. Default: up (+Z), or +X on a vertical pipe.',
  ).optional(),
  flat: z
    .enum(['top', 'bottom'])
    .optional()
    .describe(
      'Eccentric reducers only: the flat side, "top" (flat on top, FOT: +Z) or "bottom" (FOB: -Z), on a horizontal or sloped pipe. The outer surfaces of the two pipes line up on the flat side, so the smaller pipe axis moves toward it by (OD big - OD small) / 2. Give this or flatDirection.',
    ),
  flatDirection: vec3(
    'Eccentric reducers only: direction from the pipe axis toward the flat side [dx, dy, dz] (any side, needed on a vertical pipe); projected perpendicular to the pipe and normalised. Give this or flat.',
  ).optional(),
};

export const inlineAt = z.object({
  leg: z.number().int().min(0).describe('Leg index, 0 = the first leg (data.legs of route_pipe).'),
  centreDistance: z
    .number()
    .positive()
    .describe('Distance of the component centre from the leg start point of intersection, document units.'),
});

/**
 * A stored inline component for a leg of direction `legDirection`.
 * @failure a zero stem direction -> refusal (RTE_INVALID_PORT); a reducer without dn2 or a valve with dn2 -> RTE_SIZE_MISMATCH
 */
export function buildInline(
  doc: CadDocument,
  command: string,
  fields: {
    type: (typeof INLINE_COMPONENT_TYPES)[number];
    lengthMm?: number | undefined;
    endType?: 'FL' | 'BW' | undefined;
    state?: 'open' | 'closed' | undefined;
    tag?: string | undefined;
    dn2?: number | undefined;
    stemDirection?: Vec3 | undefined;
    flat?: 'top' | 'bottom' | undefined;
    flatDirection?: Vec3 | undefined;
  },
  at: { leg: number; centreDistance: number },
  legDirection: Vec3,
  path: string,
): InlineComponent | CommandResult {
  const valve = isValve(fields);
  const joint = fields.type === FLANGED_JOINT;
  const instrument = fields.type === INSTRUMENT;
  const spectacle = fields.type === SPECTACLE_BLIND;
  const oneSize = valve || isStraight(fields) || joint || instrument || spectacle;
  if (fields.state !== undefined && !spectacle)
    return refuse(doc, command, 'RTE_SIZE_MISMATCH', `${fields.type} has no state: it is for spectacleBlind`, [], [`${path}.state`]);
  if (instrument ? fields.lengthMm === undefined : fields.lengthMm !== undefined || fields.endType !== undefined)
    return refuse(
      doc,
      command,
      'RTE_SIZE_MISMATCH',
      instrument
        ? 'an instrument needs lengthMm (its face-to-face length)'
        : `${fields.type} has no lengthMm / endType: they are for instruments`,
      [],
      [`${path}.lengthMm`],
    );
  if (oneSize && fields.dn2 !== undefined)
    return refuse(doc, command, 'RTE_SIZE_MISMATCH', `${fields.type} has one size: dn2 is for reducers`, [], [`${path}.dn2`]);
  if (!oneSize && fields.dn2 === undefined)
    return refuse(doc, command, 'RTE_SIZE_MISMATCH', `a reducer needs dn2, the size the run continues at`, [], [`${path}.dn2`]);
  if (
    fields.stemDirection !== undefined &&
    !(Math.hypot(fields.stemDirection[0], fields.stemDirection[1], fields.stemDirection[2]) > 1e-12)
  )
    return refuse(doc, command, 'RTE_INVALID_PORT', 'the stem direction is zero', [], [`${path}.stemDirection`]);
  const stem = valve ? (fields.stemDirection === undefined ? defaultStem(legDirection) : unitVector(fields.stemDirection)) : undefined;
  const eccentric = fields.type === 'reducerEccentric';
  if (!eccentric && (fields.flat !== undefined || fields.flatDirection !== undefined))
    return refuse(
      doc,
      command,
      'RTE_ECCENTRIC_INVALID',
      `${fields.type} has no flat side: flat / flatDirection are for reducerEccentric`,
      [],
      [`${path}.flat`],
    );
  const flat = eccentric ? resolveFlat(fields.flat, fields.flatDirection, legDirection) : undefined;
  if (typeof flat === 'string') return refuse(doc, command, 'RTE_ECCENTRIC_INVALID', flat, [], [`${path}.flat`]);
  return {
    id: nextId(valve ? 'valve' : oneSize ? 'fitting' : 'reducer'),
    type: fields.type,
    ...(fields.tag === undefined ? {} : { tag: fields.tag }),
    leg: at.leg,
    centreDistance: at.centreDistance,
    ...(fields.dn2 === undefined ? {} : { dn2: fields.dn2 }),
    ...(stem === undefined ? {} : { stemDirection: stem }),
    ...(flat === undefined ? {} : { flatDirection: flat }),
    ...(instrument ? { lengthMm: fields.lengthMm as number, endType: fields.endType ?? 'FL' } : {}),
    ...(spectacle ? { state: fields.state ?? 'closed' } : {}),
  };
}

export interface ResolvedEndpoint {
  readonly end: PathEnd;
  readonly ref?: PortRef;
  /** Id of the port as the agent passed it. */
  readonly portId?: string;
  readonly dn?: number;
}

export const isResolved = (value: ResolvedEndpoint | CommandResult): value is ResolvedEndpoint => 'end' in value;

/**
 * A command endpoint as a path end: an open point, or a free port (and, when `expectDn` is given, of that size).
 * @failure zero open-end direction -> RTE_INVALID_PORT; unknown port -> RTE_UNKNOWN_PORT; port in use -> RTE_PORT_IN_USE; size -> RTE_SIZE_MISMATCH
 */
export function resolveEndpoint(
  doc: CadDocument,
  command: string,
  line: { readonly id: string },
  expectDn: number | null,
  endpoint: Endpoint,
  side: 'from' | 'to',
): ResolvedEndpoint | CommandResult {
  if (!('portId' in endpoint)) {
    if (endpoint.direction === undefined) return { end: { point: endpoint.point } };
    const length = Math.hypot(endpoint.direction[0], endpoint.direction[1], endpoint.direction[2]);
    if (!(length > 1e-12)) return refuse(doc, command, 'RTE_INVALID_PORT', `the ${side} direction is zero`, [], [`${side}.direction`]);
    return { end: { point: endpoint.point, direction: unitVector(endpoint.direction) } };
  }
  const resolved = resolvePortId(doc, endpoint.portId);
  if (!resolved.ok) return refuse(doc, command, resolved.code ?? 'RTE_UNKNOWN_PORT', resolved.message, [], [`${side}.portId`]);
  const { port } = resolved;
  const occupant = portOccupant(doc, port.ref);
  if (occupant !== undefined)
    return refuse(
      doc,
      command,
      'RTE_PORT_IN_USE',
      `port ${port.id} is already connected (${occupant})`,
      [port.id, occupant],
      [`${side}.portId`],
    );
  if (expectDn !== null && port.spec.dn !== expectDn)
    return refuse(
      doc,
      command,
      'RTE_SIZE_MISMATCH',
      `port ${port.id} is DN${port.spec.dn}, line ${line.id} is DN${expectDn}`,
      [port.id, line.id],
      [`${side}.portId`],
    );
  return { end: { point: port.spec.position, direction: port.spec.direction }, ref: port.ref, portId: port.id, dn: port.spec.dn };
}
