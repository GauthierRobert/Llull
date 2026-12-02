import { defineCommand, looseVec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { execute } from '@core/commands/registry';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { is3D } from '@core/model/types';
import { toMm } from '@core/model/units';
import { getBuilding } from '../../../building/model';
import { PORT_DISCIPLINES, getServicePorts, withServicePorts } from '../../../systems/ports/model';
import { makeServicePort } from '../../../systems/ports/addEquipmentPort';
import { refuse } from '../model';
import { findEquipment } from '../commands/equipmentRef';
import { levelContext, placementShape } from '../commands/newEquipment';
import { boxPart, type RawNozzle } from './assemblyKit';
import { MAX_BODY_TRIANGLES, frameMesh } from './shapeMesh';
import { commitAssembly } from './assemblyCommit';

const portSchema = z.object({
  mark: z.string().min(1).describe('Port mark, unique on the equipment (e.g. "N1", "H1").'),
  discipline: z
    .enum(['piping', ...PORT_DISCIPLINES])
    .describe('piping: a flange nozzle (needs size.dn). hvac / cableway / conduit / foundation: a service port (add_equipment_port).'),
  position: looseVec3(
    'Connection point [x, y, z] in the equipment frame (origin = middle of the shape plan bounding box at the level elevation, axes as the world), document units.',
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

type PortInput = z.infer<typeof portSchema>;

/**
 * True when a plugin derives the entity: the registry's derivation guards refuse to delete derived geometry ("... derived geometry ... read-only"), and `execute` is a pure
 * probe (the result document is dropped). Exact for every installed plugin: no id or tag convention is read.
 */
function isDerivedEntity(doc: Parameters<typeof execute>[0], id: string): boolean {
  const probe = execute(doc, 'delete_entities', { ids: [id] });
  return probe.rejected === true && /\b(derived|generated)\b/i.test(probe.summary);
}

/** The piping ports of `ports` as raw nozzles (mm) and their one rating, or the refusal with its param path. */
function pipingPorts(
  doc: Parameters<typeof toMm>[0],
  ports: readonly PortInput[],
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
      service: 'imported',
      dn: port.size.dn,
      position: port.position.map((value) => toMm(doc, value)) as [number, number, number],
      direction: port.direction as [number, number, number],
    });
  }
  const ratings = new Set(
    ports.flatMap((port) => (port.discipline === 'piping' && port.size?.rating !== undefined ? [port.size.rating] : [])),
  );
  return ratings.size > 1
    ? { code: 'EQP_PARAM_INVALID', error: 'all piping ports of one shape share one rating', path: 'ports' }
    : { piping, ratings };
}

/**
 * @affects creates 1 equipment element (plant template 'assembly', type imported) with one derived envelope box of the source shape, its piping nozzles and service ports (systems.ports)
 * @invariant the source entity is read, never changed; the equipment frame has its origin at the middle of the plan bounding box of the source at the level elevation with the world axes; the body is the welded surface of the shape (read-only; at most 20000 triangles, else the bounding-box envelope), the size / clash box is its bounding box; ports are stored in the frame and follow the equipment
 * @invariant a plugin-derived entity is recognised by asking the registry (a delete probe refused as derived or generated geometry), never by its id or tags
 * @invariant display-mesh: the body is the source entity's stored display mesh, welded and frozen at creation (no exact re-tessellation), so it is a display body, not a measurement
 * @failure unknown / 2D / building-derived shape entity (EQP_SHAPE_UNKNOWN), duplicate tag or port mark, a piping port without size.dn, a port that add_equipment_port / add_nozzle refuses -> coded refusal with the param path; nothing is changed on refusal
 */
export const addEquipmentFromShape = defineCommand({
  name: 'add_equipment_from_shape',
  description:
    'Turn an imported vendor body into tagged equipment: shape = the id of an existing 3D entity (a mesh from import_mesh / a STEP import / any solid; list ids with find_entities). The equipment takes the ' +
    'surface of the shape (its tessellation, up to 20000 triangles, welded and stored in the equipment frame) as its read-only body (render, IFC IfcTriangulatedFaceSet) and its bounding box as the size for clash, equipment list and floor loads; a shape without a mesh or with more triangles falls back to the box body (data.bodyKind "envelope"). The source entity stays untouched and gets the ports you give: ports [{ mark, discipline, position, direction, size }] with ' +
    'discipline piping (a flange nozzle, size.dn and optional size.rating, listed by equipment_ports as "<tag>:<mark>"), hvac / cableway / conduit / foundation (service ports of add_equipment_port; hvac and conduit need a size section; a foundation ' +
    'port may give boltHoles). Positions are in the equipment frame: origin = middle of the shape plan bounding box at the level elevation, axes as the world. The source entity is still drawn: hide it (or keep it as the visual). ' +
    'weightKg is the vendor weight (none is assumed); rotating marks machines for the mass ratio of add_equipment_foundation. Refusals: EQP_SHAPE_UNKNOWN, EQP_TAG_DUPLICATE, EQP_NOZZLE_MARK_DUPLICATE, EQP_PARAM_INVALID, PRT_* ' +
    '(a service port refused). Returns elementId, tag, shape, boundsMm, ports (all port ids), servicePorts, weightKg, size.',
  annotations: { readsMeshTriangles: true },
  params: z.object({
    tag: placementShape.tag,
    name: placementShape.name,
    levelId: placementShape.levelId,
    clearance: placementShape.clearance,
    shape: z.string().min(1).describe('Id of the imported 3D entity (mesh / STEP body / solid) that is the vendor body.'),
    ports: z.array(portSchema).optional().describe('Connection ports: piping nozzles and service ports.'),
    weightKg: z.number().positive().optional().describe('Vendor weight, kg.'),
    rotating: z.boolean().optional().describe('True for rotating machinery (the foundation mass ratio check applies). Default false.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, path: string, ids: string[] = []): CommandResult =>
      refuse(doc, 'add_equipment_from_shape', code, message, ids, [path]);
    const source = Object.hasOwn(doc.entities, params.shape) ? doc.entities[params.shape] : undefined;
    if (source === undefined) return fail('EQP_SHAPE_UNKNOWN', `no entity ${params.shape}`, 'shape');
    if (!is3D(source) || isDerivedEntity(doc, source.id))
      return fail(
        'EQP_SHAPE_UNKNOWN',
        `${params.shape} is not an imported 3D body (2D shapes and geometry another command derives, such as building, support, foundation or route bodies, is refused)`,
        'shape',
        [source.id],
      );
    const context = levelContext(doc, 'add_equipment_from_shape', params.levelId);
    if (!context.ok) return context.result;
    const level = getBuilding(doc).levels[context.levelId];
    const { min, max } = entityBoundsInDoc(doc, source);
    const size = [0, 1, 2].map((axis) => toMm(doc, (max[axis] as number) - (min[axis] as number)));
    if (!size.every((value) => Number.isFinite(value) && value > 0))
      return fail('EQP_SHAPE_UNKNOWN', `${params.shape} has no volume (bounding box ${JSON.stringify([min, max])})`, 'shape', [source.id]);
    const centre: [number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
    // a document without levels gets its default level (elevation 0) from the commit
    const elevation = level === undefined ? 0 : level.elevation;
    const collected = pipingPorts(doc, params.ports ?? []);
    if ('error' in collected) return fail(collected.code, collected.error, collected.path);
    const { piping, ratings } = collected;
    const mesh = frameMesh(entityToTriangles(source, doc), (vertex) => [
      vertex[0] - centre[0],
      vertex[1] - centre[1],
      vertex[2] - elevation,
    ]);
    const result = commitAssembly(
      doc,
      'add_equipment_from_shape',
      {
        tag: params.tag,
        name: params.name ?? params.tag,
        location: centre,
        levelId: params.levelId,
        clearance: params.clearance,
        frame: 'world',
      },
      {
        type: 'imported',
        parts: [
          {
            ...boxPart(
              mesh === null ? 'body' : 'envelope',
              `Imported body ${params.shape}`,
              [0, 0, toMm(doc, (min[2] + max[2]) / 2 - elevation)],
              [size[0] as number, size[1] as number, size[2] as number],
            ),
            ...(mesh === null ? {} : { envelope: true as const }),
          },
        ],
        nozzles: piping,
        ...(mesh === null ? {} : { mesh }),
        parameters: { sourceEntity: params.shape, lengthMm: size[0] as number, widthMm: size[1] as number, heightMm: size[2] as number },
        rotating: params.rotating ?? false,
        rating: [...ratings][0] ?? 'CL150',
        weightKg: params.weightKg,
        sourceEntityId: params.shape,
        defaulted: ratings.size === 0 && piping.length > 0 ? ['rating = CL150'] : [],
        keepElevation: true,
      },
      ({ tag }) =>
        `${tag} equipment from shape ${params.shape}, envelope ${size.map((value) => +value.toFixed(3)).join(' x ')} mm, body ${mesh === null ? 'the bounding box (no mesh or more than ' + MAX_BODY_TRIANGLES + ' triangles)' : `the shape surface (${mesh.indices.length / 3} triangles)`}, ${piping.length} nozzle(s)`,
      {
        shape: params.shape,
        bodyKind: mesh === null ? 'envelope' : 'mesh',
        triangles: mesh === null ? 0 : mesh.indices.length / 3,
        boundsMm: { min: min.map((value) => toMm(doc, value)), max: max.map((value) => toMm(doc, value)) },
      },
    );
    if (result.rejected === true) return result;
    const element = findEquipment(getBuilding(result.document), params.tag.trim());
    if (element === undefined) return fail('EQP_PARAM_INVALID', 'the equipment was not created', 'tag');
    let next = result.document;
    const serviceIds: string[] = [];
    const recordIds: string[] = [];
    for (const [index, port] of (params.ports ?? []).entries()) {
      if (port.discipline === 'piping') continue;
      const made = makeServicePort(next, element, {
        mark: port.mark,
        discipline: port.discipline,
        location: { position: port.position, direction: port.direction },
        shape: port.size?.shape,
        diameterMm: port.size?.diameterMm,
        widthMm: port.size?.widthMm,
        depthMm: port.size?.depthMm,
        boltHoles: port.boltHoles,
      });
      if ('code' in made) return fail(made.code, `port ${port.mark}: ${made.reason}`, `ports.${index}.${made.path}`);
      const slice = getServicePorts(next);
      next = withServicePorts(next, {
        ...slice,
        ports: { ...slice.ports, [made.port.id]: made.port },
        order: [...slice.order, made.port.id],
      });
      serviceIds.push(`${element.mark}:${made.port.mark}`);
      recordIds.push(made.port.id);
    }
    const data = result.data as { ports?: string[] } | undefined;
    return {
      ...result,
      document: next,
      affected: [...result.affected, ...recordIds],
      summary: `${result.summary} Service ports: ${serviceIds.length === 0 ? 'none' : serviceIds.join(', ')}.`,
      data: { ...(result.data as object), ports: [...(data?.ports ?? []), ...serviceIds], servicePorts: serviceIds },
    };
  },
});
