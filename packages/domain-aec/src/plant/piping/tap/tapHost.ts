/** The host parameter of the tap commands and its resolution to a stored `TapHost` (S3P-M11, FR-S3P-21). */

import { vec3, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { TapHost } from '@aec/plant/types';
import { resolvePortId } from '../ports';
import { MAX_TAP_ID_LENGTH, MAX_TAP_OFFSET_MM } from './tapBounds';
import { equipmentOf } from './tapSurface';

const offset = (what: string): z.ZodOptional<z.ZodNumber> => z.number().min(0).max(MAX_TAP_OFFSET_MM).optional().describe(what);

export const onSchema = z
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

export interface HostFailure {
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
  readonly path: string;
}

export function hostOf(doc: CadDocument, on: z.output<typeof onSchema>): TapHost | HostFailure {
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

export const describeHost = (host: TapHost): string =>
  host.kind === 'part'
    ? `part ${host.partId}`
    : host.kind === 'nozzle'
      ? `the neck of ${host.equipmentId}:${host.nozzleId}`
      : `the shell of ${host.equipmentId}`;
