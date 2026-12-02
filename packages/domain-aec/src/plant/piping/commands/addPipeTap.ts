import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed } from '@core/commands/noop';
import type { Vec3 } from '@core/model/vectors';
import type { PipeTap, TapHost, TieInPoint } from '@aec/plant/types';
import { add3, scale3 } from '@lib/vec3';
import { nextId } from '@lib/id';
import { getPiping, refuse, withPiping } from '../model';
import { resolvePortId } from '../ports';
import { equipmentOf, isSurface, tapSurface } from '../tap/tapSurface';
import { DEFAULT_TAP_STUB_MM, MAX_TAP_ID_LENGTH, MAX_TAP_OFFSET_MM, MAX_TAP_STUB_MM, TAP_PURPOSES } from '../tap/tapBounds';
import { END_TYPES } from './tieIn';

const NAME = 'add_pipe_tap';

const offset = (what: string): z.ZodOptional<z.ZodNumber> => z.number().min(0).max(MAX_TAP_OFFSET_MM).optional().describe(what);

const onSchema = z
  .union([
    z.object({
      runPart: z
        .object({
          partId: z
            .string()
            .min(1)
            .max(MAX_TAP_ID_LENGTH)
            .describe('Derived part id "<runId>/<kind>-<k>", e.g. "run-3.1/pipe-2" (piping_takeoff data.parts[].id).'),
          atMm: offset(
            'Distance from the first port of the part along its axis, mm (default the middle). Not for elbows (the outer crown is tapped).',
          ),
          direction: vec3(
            'Radial direction of the tap [dx, dy, dz] (projected perpendicular to the axis); default +Z, else +Y.',
          ).optional(),
        })
        .describe('A pipe piece, fitting or valve body of a routed run.'),
    }),
    z.object({
      nozzle: z
        .object({
          portId: z.string().min(1).max(MAX_TAP_ID_LENGTH).describe('Equipment nozzle "<tag>:<mark>" (equipment_ports).'),
          atMm: offset('Distance from the flange face along the neck toward the shell, mm (default half the neck).'),
          direction: vec3('Radial direction of the tap [dx, dy, dz]; default +Z, else +Y.').optional(),
        })
        .describe('The neck of an equipment nozzle.'),
    }),
    z.object({
      equipmentShell: z
        .object({
          equipment: z.string().min(1).max(MAX_TAP_ID_LENGTH).describe('Equipment tag (the element mark) or element id.'),
          elevationMm: z.number().finite().optional().describe('Vertical shells and tanks: height above the bottom tangent line, mm.'),
          stationMm: z.number().finite().optional().describe('Horizontal shells: station from the left tangent line, mm.'),
          orientationDeg: z
            .number()
            .finite()
            .describe(
              'Angle round the shell, degrees (the add_nozzle convention: vertical 0 = plant north +Y clockwise; horizontal 0 = top, 90 = +Y side).',
            ),
        })
        .describe('The shell of a parametric vessel, tank or exchanger.'),
    }),
  ])
  .describe('What the tap sits on: { runPart }, { nozzle } or { equipmentShell }.');

/**
 * @affects creates 1 tie-in point in plant.piping with its tap record (no geometry); the tap is stale when its host moves or vanishes (check_piping RTE_TAP_STALE / RTE_TAP_HOST_MISSING)
 * @invariant the port stands stubMm off the host surface along its outward direction, with its own size and end type; the host is stored as ids and parameters, never as a tag; tags are unique with the tie-in tags
 * @failure unknown / unsuitable host -> RTE_TAP_HOST_UNKNOWN / RTE_TAP_HOST_INVALID; tag in use -> RTE_DUPLICATE_TAG; a non-mm document -> RTE_UNITS_UNSUPPORTED
 */
export const addPipeTap = defineCommand({
  name: NAME,
  description:
    'Add a TAP (a drain, vent or instrument connection) on a routed part, an equipment nozzle neck or an equipment shell, with its own nominal size and end type (BW, SW, SC, FL ...): a tie-in whose port stands on the host surface, ' +
    'stubMm (default 100) off it along the outward direction, so route_pipe / route_problem can START from it with { portId }. on = { runPart: { partId "<runId>/<kind>-<k>" (piping_takeoff lists them: a pipe piece, an elbow, bend or mitre (outer crown), a tee, reducer or valve body), atMm?, direction? } } ' +
    '(a flange, gasket, bolt set, olet, stub-in or sleeve is refused: tap the pipe or the fitting), or { nozzle: { portId "<tag>:<mark>", atMm? (from the flange face along the neck, default half), direction? } }, or ' +
    '{ equipmentShell: { equipment (tag or element id), elevationMm (vertical shell) | stationMm (horizontal shell), orientationDeg (the nozzle convention: vertical 0 = +Y north, clockwise; horizontal 0 = top) } } on a parametric vessel / tank / exchanger. ' +
    'Mm documents only. Returns the tie-in id (affected[0]) = data.tapId; data = { tapId, tag, purpose, host, surfacePoint, position, direction, dn, endType }. The tap is a data record: when its host later moves, is re-routed or vanishes, check_piping reports RTE_TAP_STALE / RTE_TAP_HOST_MISSING. Next: create_pipeline, then route_pipe from { portId: tapId }.',
  params: z.object({
    on: onSchema,
    dn: z.number().int().positive().describe('Nominal size DN of the tap connection (e.g. 20).'),
    purpose: z.enum(TAP_PURPOSES).describe('drain (low point), vent (high point) or instrument connection.'),
    endType: z
      .enum(END_TYPES)
      .describe('End type of the tap face: BW butt weld, FL flanged, SW socket weld, SC screwed, PL plain, WAF wafer, LUG lug.'),
    tag: z
      .string()
      .min(1)
      .max(MAX_TAP_ID_LENGTH)
      .optional()
      .describe('Unique tag (shared with the tie-in tags). Default "<PURPOSE>-<n>" e.g. "DRAIN-1".'),
    stubMm: z
      .number()
      .positive()
      .max(MAX_TAP_STUB_MM)
      .optional()
      .describe(`Length of the stub from the host surface to the port face, mm (default ${DEFAULT_TAP_STUB_MM}).`),
    rating: z.string().optional().describe("Pressure rating of the face, e.g. 'CL150' or 'PN16'."),
    facing: z.enum(['RF', 'FF', 'RTJ']).optional().describe('Flange facing (flanged ends).'),
  }),
  run: (doc, params): CommandResult => {
    if (doc.units !== 'mm')
      return refuse(doc, NAME, 'RTE_UNITS_UNSUPPORTED', `plant lengths and catalogue dimensions are mm; this document is in ${doc.units}`);
    const piping = getPiping(doc);
    const host = hostOf(doc, params.on);
    if ('code' in host) return refuse(doc, NAME, host.code, host.message, host.ids, [host.path]);
    const surface = tapSurface(doc, host);
    if (!isSurface(surface)) return refuse(doc, NAME, surface.code, surface.message, surface.ids, [surface.path]);
    const used = new Set(piping.tieInOrder.map((id) => piping.tieIns[id]?.tag));
    let tag = params.tag;
    if (tag === undefined) {
      let n = 1;
      while (used.has(`${params.purpose.toUpperCase()}-${n}`)) n += 1;
      tag = `${params.purpose.toUpperCase()}-${n}`;
    }
    const clash = piping.tieInOrder.find((id) => piping.tieIns[id]?.tag === tag);
    if (clash !== undefined) return refuse(doc, NAME, 'RTE_DUPLICATE_TAG', `tag "${tag}" is used by ${clash}`, [clash], ['tag']);
    const stubMm = params.stubMm ?? DEFAULT_TAP_STUB_MM;
    const position: Vec3 = add3(surface.point, scale3(surface.direction, stubMm));
    const id = nextId('tie');
    const tap: PipeTap = { purpose: params.purpose, host, surface: surface.point, stubMm };
    const tieIn: TieInPoint = {
      id,
      tag,
      kind: 'tie_in',
      port: {
        position,
        direction: surface.direction,
        dn: params.dn,
        endType: params.endType,
        ...(params.rating === undefined ? {} : { rating: params.rating }),
        ...(params.facing === undefined ? {} : { facing: params.facing }),
      },
      tap,
    };
    const next = withPiping(doc, { ...piping, tieIns: { ...piping.tieIns, [id]: tieIn }, tieInOrder: [...piping.tieInOrder, id] });
    const round = (v: Vec3): Vec3 => [+v[0].toFixed(6), +v[1].toFixed(6), +v[2].toFixed(6)];
    return {
      ...changed(
        next,
        `${NAME}: ${params.purpose} tap ${id} "${tag}" DN${params.dn} ${params.endType} on ${describe(host)} at [${round(surface.point).join(', ')}], port ${stubMm} mm out along [${round(surface.direction).join(', ')}].`,
        [id],
      ),
      data: {
        tapId: id,
        tag,
        purpose: params.purpose,
        host,
        surfacePoint: round(surface.point),
        position: round(position),
        direction: round(surface.direction),
        dn: params.dn,
        endType: params.endType,
      },
    };
  },
});

function hostOf(
  doc: Parameters<typeof tapSurface>[0],
  on: z.output<typeof onSchema>,
): TapHost | { code: string; message: string; ids: readonly string[]; path: string } {
  if ('runPart' in on) {
    const { partId, atMm, direction } = on.runPart;
    const runId = partId.slice(0, Math.max(0, partId.lastIndexOf('/')));
    return {
      kind: 'part',
      runId,
      partId,
      ...(atMm === undefined ? {} : { atMm }),
      ...(direction === undefined ? {} : { direction: [direction[0], direction[1], direction[2]] as Vec3 }),
    };
  }
  if ('nozzle' in on) {
    const resolved = resolvePortId(doc, on.nozzle.portId);
    if (!resolved.ok || resolved.port.ref.kind !== 'nozzle')
      return {
        code: 'RTE_TAP_HOST_UNKNOWN',
        message: `"${on.nozzle.portId}" is not an equipment nozzle "<tag>:<mark>"`,
        ids: [on.nozzle.portId],
        path: 'on.nozzle.portId',
      };
    const { equipmentId, nozzleId } = resolved.port.ref;
    return {
      kind: 'nozzle',
      equipmentId,
      nozzleId,
      ...(on.nozzle.atMm === undefined ? {} : { atMm: on.nozzle.atMm }),
      ...(on.nozzle.direction === undefined
        ? {}
        : { direction: [on.nozzle.direction[0], on.nozzle.direction[1], on.nozzle.direction[2]] as Vec3 }),
    };
  }
  const { equipment, elevationMm, stationMm, orientationDeg } = on.equipmentShell;
  const found = equipmentOf(doc, equipment);
  if ('code' in found) return found;
  return {
    kind: 'shell',
    equipmentId: found.element.id,
    orientationDeg,
    ...(elevationMm === undefined ? {} : { elevationMm }),
    ...(stationMm === undefined ? {} : { stationMm }),
  };
}

const describe = (host: TapHost): string =>
  host.kind === 'part'
    ? `part ${host.partId}`
    : host.kind === 'nozzle'
      ? `the neck of ${host.equipmentId}:${host.nozzleId}`
      : `the shell of ${host.equipmentId}`;
