/** Ports shared by the commands that take their connections as data (`add_equipment_from_shape`, `add_designed_equipment`): the port schema, piping nozzles, service ports and the derived-entity probe. */

import { looseVec3, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { EquipmentElement } from '@aec/building/types';
import { PORT_DISCIPLINES, getServicePorts, withServicePorts } from '../../../systems/ports/model';
import { makeServicePort } from '../../../systems/ports/addEquipmentPort';
import type { RawNozzle } from './assemblyKit';

export const portSchema = z.object({
  mark: z.string().min(1).describe('Port mark, unique on the equipment (e.g. "N1", "H1").'),
  discipline: z
    .enum(['piping', ...PORT_DISCIPLINES])
    .describe('piping: a flange nozzle (needs size.dn). hvac / cableway / conduit / foundation: a service port (add_equipment_port).'),
  position: looseVec3(
    'Connection point [x, y, z] in the equipment frame (origin and axes as the command says), in the length unit named by the command (mm or document units).',
  ),
  direction: looseVec3('Direction away from the equipment [dx, dy, dz].'),
  size: z
    .object({
      dn: z.number().int().positive().optional().describe('Piping: nozzle DN.'),
      rating: z.string().min(1).optional().describe('Piping: flange rating (CL150, PN16 ...). Default CL150.'),
      shape: z.enum(['round', 'rect']).optional().describe('hvac / conduit: section shape.'),
      diameterMm: z.number().optional().describe('Round section diameter, mm.'),
      widthMm: z.number().optional().describe('Rectangular section width, mm.'),
      depthMm: z.number().optional().describe('Rectangular section depth, mm.'),
    })
    .optional()
    .describe('Size of the connection: DN for piping, the section for hvac / conduit ports.'),
  boltHoles: z.array(z.array(z.number())).optional().describe('Foundation port: anchor bolt holes [x, y] in the equipment frame.'),
});

export type PortInput = z.infer<typeof portSchema>;

/**
 * True when a plugin derives the entity: the registry's derivation guards refuse to delete derived geometry ("... derived geometry ... read-only"), and `execute` is a pure
 * probe (the result document is dropped). Exact for every installed plugin: no id or tag convention is read.
 */
export function isDerivedEntity(doc: CadDocument, id: string): boolean {
  const probe = execute(doc, 'delete_entities', { ids: [id] });
  return probe.rejected === true && /\b(derived|generated)\b/i.test(probe.summary);
}

/** The piping ports of `ports` as raw nozzles (mm, positions through `place`) and their one rating, or the refusal with its param path. */
export function pipingPorts(
  ports: readonly PortInput[],
  place: (position: readonly number[]) => [number, number, number],
  service: string,
): { piping: RawNozzle[]; ratings: Set<string> } | { error: string; code: string; path: string } {
  const marks = ports.map((port) => port.mark);
  const twin = marks.find((mark, index) => marks.indexOf(mark) !== index);
  if (twin !== undefined) return { code: 'EQP_NOZZLE_MARK_DUPLICATE', error: `port mark ${twin} is used twice`, path: 'ports' };
  const piping: RawNozzle[] = [];
  for (const [index, port] of ports.entries()) {
    if (port.discipline !== 'piping') continue;
    if (port.size?.dn === undefined)
      return { code: 'EQP_PARAM_INVALID', error: `piping port ${port.mark} needs size.dn`, path: `ports.${index}.size.dn` };
    piping.push({
      mark: port.mark,
      service,
      dn: port.size.dn,
      position: place(port.position),
      direction: port.direction as [number, number, number],
    });
  }
  const ratings = new Set(
    ports.flatMap((port) => (port.discipline === 'piping' && port.size?.rating !== undefined ? [port.size.rating] : [])),
  );
  return ratings.size > 1
    ? { code: 'EQP_PARAM_INVALID', error: 'all piping ports of one equipment share one rating', path: 'ports' }
    : { piping, ratings };
}

/** `doc` with the non-piping ports of `ports` added to `element` as service ports (positions through `place`), or the refusal; `ids` are the public ids, `recordIds` the slice ids. */
export function addServicePorts(
  doc: CadDocument,
  element: EquipmentElement,
  ports: readonly PortInput[],
  place: (position: readonly number[]) => number[],
): { document: CadDocument; ids: string[]; recordIds: string[] } | { code: string; error: string; path: string } {
  let next = doc;
  const ids: string[] = [];
  const recordIds: string[] = [];
  for (const [index, port] of ports.entries()) {
    if (port.discipline === 'piping') continue;
    const made = makeServicePort(next, element, {
      mark: port.mark,
      discipline: port.discipline,
      location: { position: place(port.position), direction: port.direction },
      shape: port.size?.shape,
      diameterMm: port.size?.diameterMm,
      widthMm: port.size?.widthMm,
      depthMm: port.size?.depthMm,
      boltHoles: port.boltHoles,
    });
    if ('code' in made) return { code: made.code, error: `port ${port.mark}: ${made.reason}`, path: `ports.${index}.${made.path}` };
    const slice = getServicePorts(next);
    next = withServicePorts(next, {
      ...slice,
      ports: { ...slice.ports, [made.port.id]: made.port },
      order: [...slice.order, made.port.id],
    });
    ids.push(`${element.mark}:${made.port.mark}`);
    recordIds.push(made.port.id);
  }
  return { document: next, ids, recordIds };
}
