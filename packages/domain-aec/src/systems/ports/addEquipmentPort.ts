/** `add_equipment_port` (gap 12 FR-S3P-16, TR-S3P-06): an HVAC, cableway, conduit or foundation connection point on equipment, in the equipment frame. */

import { defineCommand, looseVec2, looseVec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { len3, scale3 } from '@lib/vec3';
import { refuse } from '../hvac/codes';
import type { CadDocument } from '@core/model/types';
import type { EquipmentElement } from '@aec/building/types';
import {
  PORT_DISCIPLINES,
  findEquipment,
  getServicePorts,
  withServicePorts,
  worldPort,
  type PortDiscipline,
  type PortSection,
  type ServicePort,
} from './model';

const MARK = /^[A-Za-z0-9._-]+$/;

/**
 * @affects systems.ports.ports[new id]
 * @invariant the port is stored in the equipment frame (origin = plan location at the level elevation, rotated with the equipment) and resolved to world on read, so it follows a move; marks are unique per equipment across nozzles and ports
 * @failure unknown equipment -> PRT_EQUIPMENT_UNKNOWN; mark taken -> PRT_DUPLICATE; zero direction / bad mark / non-positive section, an hvac port without a section -> PRT_INVALID; discipline piping -> PRT_USE_NOZZLE; boltHoles on a non-foundation port or not a list of [x, y] -> PRT_INVALID
 */
export const addEquipmentPort = defineCommand({
  name: 'add_equipment_port',
  description:
    'Add a service port to equipment: discipline "hvac" (duct connection: route_duct from { portId: "<mark>:<port mark>" }), "cableway", "conduit" or "foundation". location.position is in the equipment frame ' +
    '(origin = its plan location at the level elevation, x along the equipment, rotated with it), location.direction points away from the equipment. An hvac port has a section: shape "round" + diameterMm or "rect" + widthMm + depthMm. ' +
    'A foundation port may carry boltHoles (the anchor bolt pattern [x, y] of the equipment base, equipment frame, mm) that add_equipment_foundation reads; cableway / conduit ports are where route_containment starts or ends (from { port }). ' +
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
    boltHoles: z
      .array(looseVec2('Bolt hole [x, y] in the equipment frame, mm.'))
      .describe(
        'Foundation port only: the anchor bolt pattern of the equipment base as [x, y] points in the equipment frame, mm; add_equipment_foundation reads it instead of the footprint corners.',
      )
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    const element = findEquipment(doc, params.equipment);
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'add_equipment_port', code, reason, [], paths);
    if (params.discipline === 'piping') return fail('PRT_USE_NOZZLE', 'a piping connection is a nozzle', ['discipline']);
    if (element === undefined) return fail('PRT_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`, ['equipment']);
    const made = makeServicePort(doc, element, { ...params, discipline: params.discipline });
    if ('code' in made) return fail(made.code, made.reason, [made.path]);
    const { port } = made;
    const slice = getServicePorts(doc);
    const next = withServicePorts(doc, { ...slice, ports: { ...slice.ports, [port.id]: port }, order: [...slice.order, port.id] });
    const world = worldPort(next, port);
    return {
      document: next,
      summary: `Added ${params.discipline} port ${element.mark}:${params.mark} at ${JSON.stringify(world?.position ?? port.position)} facing ${JSON.stringify(world?.direction ?? port.direction)}.`,
      affected: [port.id, element.id],
      data: { portId: `${element.mark}:${params.mark}`, position: world?.position, direction: world?.direction },
    };
  },
});

export interface ServicePortInput {
  readonly mark: string;
  readonly discipline: PortDiscipline;
  readonly location: { readonly position: readonly number[]; readonly direction: readonly number[] };
  readonly shape?: 'round' | 'rect' | undefined;
  readonly diameterMm?: number | undefined;
  readonly widthMm?: number | undefined;
  readonly depthMm?: number | undefined;
  readonly boltHoles?: ReadonlyArray<readonly number[]> | undefined;
}

/** The service port record of `input` on `element` (id minted with `nextId`), or the coded refusal with its param path; the document is not changed. */
export function makeServicePort(
  doc: CadDocument,
  element: EquipmentElement,
  input: ServicePortInput,
): { readonly port: ServicePort } | { readonly code: string; readonly reason: string; readonly path: string } {
  const bad = (code: string, reason: string, path: string): { code: string; reason: string; path: string } => ({ code, reason, path });
  if (!MARK.test(input.mark)) return bad('PRT_INVALID', 'the mark may hold letters, digits, dot, underscore, hyphen', 'mark');
  const slice = getServicePorts(doc);
  const taken =
    (element.plant?.nozzles ?? []).some((nozzle) => nozzle.mark === input.mark) ||
    Object.values(slice.ports).some((port) => port.equipmentId === element.id && port.mark === input.mark);
  if (taken) return bad('PRT_DUPLICATE', `${element.mark} already has a nozzle or port ${input.mark}`, 'mark');
  const [position, direction] = [input.location.position, input.location.direction];
  if (position.length !== 3 || !position.every(Number.isFinite) || direction.length !== 3 || !(len3(direction as Vec3) > 0))
    return bad('PRT_INVALID', 'location needs position [x, y, z] and a non-zero direction [dx, dy, dz]', 'location');
  const section = sectionOf(input);
  if (typeof section === 'string') return bad('PRT_INVALID', section, 'shape');
  if (input.discipline === 'hvac' && section === undefined)
    return bad('PRT_INVALID', 'an hvac port needs a section (shape + size)', 'shape');
  const holes = boltHolesOf(input);
  if (typeof holes === 'string') return bad('PRT_INVALID', holes, 'boltHoles');
  return {
    port: {
      id: nextId('sport'),
      equipmentId: element.id,
      mark: input.mark,
      discipline: input.discipline,
      position: position as Vec3,
      direction: scale3(direction as Vec3, 1 / len3(direction as Vec3)),
      ...(section === undefined ? {} : { section }),
      ...(holes === undefined ? {} : { boltHoles: holes }),
    },
  };
}

/** The bolt holes [x, y] (equipment frame, mm) of a foundation port, undefined when none are given, or the reason they are wrong. */
function boltHolesOf(input: ServicePortInput): ReadonlyArray<readonly [number, number]> | undefined | string {
  if (input.boltHoles === undefined) return undefined;
  if (input.discipline !== 'foundation') return 'boltHoles belong to a foundation port';
  const holes = input.boltHoles;
  if (holes.length === 0 || !holes.every((hole) => hole.length === 2 && hole.every(Number.isFinite)))
    return 'boltHoles is a non-empty list of [x, y] in the equipment frame, mm';
  return holes.map((hole): readonly [number, number] => [hole[0] as number, hole[1] as number]);
}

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
