/** `add_equipment_port` (gap 12 FR-S3P-16, TR-S3P-06): an HVAC, cableway, conduit or foundation connection point on equipment, in the equipment frame. */

import { defineCommand, looseVec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { len3, scale3 } from '@lib/vec3';
import { refuse } from '../hvac/codes';
import { PORT_DISCIPLINES, findEquipment, getServicePorts, withServicePorts, worldPort, type PortSection, type ServicePort } from './model';

const MARK = /^[A-Za-z0-9._-]+$/;

/**
 * @affects systems.ports.ports[new id]
 * @invariant the port is stored in the equipment frame (origin = plan location at the level elevation, rotated with the equipment) and resolved to world on read, so it follows a move; marks are unique per equipment across nozzles and ports
 * @failure unknown equipment -> PRT_EQUIPMENT_UNKNOWN; mark taken -> PRT_DUPLICATE; zero direction / bad mark / non-positive section, an hvac port without a section -> PRT_INVALID; discipline piping -> PRT_USE_NOZZLE
 */
export const addEquipmentPort = defineCommand({
  name: 'add_equipment_port',
  description:
    'Add a service port to equipment: discipline "hvac" (duct connection: route_duct from { portId: "<mark>:<port mark>" }), "cableway", "conduit" or "foundation". location.position is in the equipment frame ' +
    '(origin = its plan location at the level elevation, x along the equipment, rotated with it), location.direction points away from the equipment. An hvac port has a section: shape "round" + diameterMm or "rect" + widthMm + depthMm. ' +
    'Piping connections are nozzles (add_nozzle). The port follows the equipment when it moves.',
  params: z.object({
    equipment: z.string().describe('Equipment mark (tag) or element id.'),
    mark: z.string().describe('Port mark, unique on the equipment (e.g. "SA1").'),
    discipline: z.enum([...PORT_DISCIPLINES, 'piping']).describe('Service of the port.'),
    location: z
      .object({
        position: looseVec3('Connection point [x, y, z] in the equipment frame, mm.'),
        direction: looseVec3('Direction away from the equipment [dx, dy, dz].'),
      })
      .describe('Where the port is and which way it faces.'),
    shape: z.enum(['round', 'rect']).describe('Section shape of an hvac / conduit port.').optional(),
    diameterMm: z.number().describe('Round section diameter, mm.').optional(),
    widthMm: z.number().describe('Rectangular section width, mm.').optional(),
    depthMm: z.number().describe('Rectangular section depth, mm.').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'add_equipment_port', code, reason, [], paths);
    if (params.discipline === 'piping') return fail('PRT_USE_NOZZLE', 'a piping connection is a nozzle', ['discipline']);
    const element = findEquipment(doc, params.equipment);
    if (element === undefined) return fail('PRT_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`, ['equipment']);
    if (!MARK.test(params.mark)) return fail('PRT_INVALID', 'the mark may hold letters, digits, dot, underscore, hyphen', ['mark']);
    const slice = getServicePorts(doc);
    const taken =
      (element.plant?.nozzles ?? []).some((nozzle) => nozzle.mark === params.mark) ||
      Object.values(slice.ports).some((port) => port.equipmentId === element.id && port.mark === params.mark);
    if (taken) return fail('PRT_DUPLICATE', `${element.mark} already has a nozzle or port ${params.mark}`, ['mark']);
    const [position, direction] = [params.location.position, params.location.direction];
    if (position.length !== 3 || !position.every(Number.isFinite) || direction.length !== 3 || !(len3(direction as Vec3) > 0))
      return fail('PRT_INVALID', 'location needs position [x, y, z] and a non-zero direction [dx, dy, dz]', ['location']);
    const section = sectionOf(params);
    if (typeof section === 'string') return fail('PRT_INVALID', section, ['shape']);
    if (params.discipline === 'hvac' && section === undefined)
      return fail('PRT_INVALID', 'an hvac port needs a section (shape + size)', ['shape']);
    const port: ServicePort = {
      id: nextId('sport'),
      equipmentId: element.id,
      mark: params.mark,
      discipline: params.discipline,
      position: position as Vec3,
      direction: scale3(direction as Vec3, 1 / len3(direction as Vec3)),
      ...(section === undefined ? {} : { section }),
    };
    const next = withServicePorts(doc, { ...slice, ports: { ...slice.ports, [port.id]: port }, order: [...slice.order, port.id] });
    const world = worldPort(next, port);
    return {
      document: next,
      summary: `Added ${params.discipline} port ${element.mark}:${params.mark} at ${JSON.stringify(world?.position ?? position)} facing ${JSON.stringify(world?.direction ?? direction)}.`,
      affected: [port.id, element.id],
      data: { portId: `${element.mark}:${params.mark}`, position: world?.position, direction: world?.direction },
    };
  },
});

function sectionOf(params: {
  shape?: 'round' | 'rect' | undefined;
  diameterMm?: number | undefined;
  widthMm?: number | undefined;
  depthMm?: number | undefined;
}): PortSection | undefined | string {
  if (params.shape === undefined) return undefined;
  if (params.shape === 'round')
    return params.diameterMm !== undefined && params.diameterMm > 0
      ? { shape: 'round', diameterMm: params.diameterMm }
      : 'a round port needs diameterMm > 0';
  return params.widthMm !== undefined && params.depthMm !== undefined && params.widthMm > 0 && params.depthMm > 0
    ? { shape: 'rect', widthMm: params.widthMm, depthMm: params.depthMm }
    : 'a rect port needs widthMm and depthMm > 0';
}
