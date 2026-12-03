import { defineCommand, looseVec3, z } from '@core/commands/schema';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { is3D, type CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { fromMm, toMm } from '@core/model/units';
import { applyEulerXYZ } from '@lib/eulerRotation';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { getBuilding } from '../../../building/model';
import { locationParam } from '../commands/newEquipment';
import { findEquipment } from '../commands/equipmentRef';
import { refuse } from '../model';
import { assemblyOrigin, type RawPart } from './assemblyKit';
import { assemblyShape, commitAssembly, ratingOf } from './assemblyCommit';
import { addServicePorts, isDerivedEntity, pipingPorts, portSchema } from './designedPorts';
import { MAX_BODY_TRIANGLES, frameMesh } from './shapeMesh';

const MAX_PARTS = 200;
const DEGREES = Math.PI / 180;

const partSchema = z.object({
  name: z.string().min(1).optional().describe('Label of the part, e.g. "shell". Default: its shape and number.'),
  shape: z
    .enum(['box', 'cylinder', 'cone', 'dish', 'mesh'])
    .describe(
      'box: lengthMm x widthMm x heightMm, centred on position. cylinder: diameterMm x heightMm, axis +Z, centred. cone: a cone or frustum on its base circle (bottomDiameterMm, topDiameterMm, heightMm), axis +Z from position. dish: a dished head (diameterMm, depthMm) on its base circle, apex +Z. mesh: the surface of the 3D entity `source`, centred on position.',
    ),
  position: looseVec3(
    'Part origin [x, y, z] in your design frame, mm: the centre of a box / cylinder / mesh, the centre of the base circle of a cone / dish.',
  ),
  rotationDeg: looseVec3(
    'Rotation about the part origin [rx, ry, rz], degrees, same convention as entity rotations (z applied first). Default none. A vertical cylinder rotated [0, 90, 0] lies along X.',
  ).optional(),
  lengthMm: z.number().positive().optional().describe('Box: length along X, mm.'),
  widthMm: z.number().positive().optional().describe('Box: width along Y, mm.'),
  heightMm: z.number().positive().optional().describe('Box, cylinder, cone: height along Z, mm.'),
  diameterMm: z.number().positive().optional().describe('Cylinder, dish: diameter, mm.'),
  bottomDiameterMm: z.number().positive().optional().describe('Cone: diameter of the base circle, mm.'),
  topDiameterMm: z.number().min(0).optional().describe('Cone: diameter of the top circle, mm; 0 = a pointed cone.'),
  depthMm: z.number().positive().optional().describe('Dish: rise of the dome above its base circle, mm (D / 4 is a 2:1 ellipsoidal head).'),
  source: z
    .string()
    .min(1)
    .optional()
    .describe('Mesh: id of an existing 3D entity (imported mesh, STEP body, solid) whose surface is the part.'),
});

type PartInput = z.infer<typeof partSchema>;
type Failure = { readonly code: string; readonly error: string; readonly path: string };

/** The part as a raw part (mm, design frame) with its rotated bounds, or the refusal. */
function rawPart(
  doc: CadDocument,
  ctx: ExecutionContext,
  input: PartInput,
  index: number,
  budget: { triangles: number },
): RawPart | Failure {
  const at = `parts.${index}`;
  const missing = (field: string): Failure => ({
    code: 'EQP_PARAM_INVALID',
    error: `a ${input.shape} part needs ${field}`,
    path: `${at}.${field}`,
  });
  const label = input.name ?? `${input.shape} ${index + 1}`;
  const part = `${input.shape}-${index + 1}`;
  const rotation: Vec3 =
    input.rotationDeg === undefined
      ? [0, 0, 0]
      : [input.rotationDeg[0] * DEGREES, input.rotationDeg[1] * DEGREES, input.rotationDeg[2] * DEGREES];
  if (input.position.length !== 3 || !input.position.every(Number.isFinite))
    return { code: 'EQP_PARAM_INVALID', error: 'position must be [x, y, z]', path: `${at}.position` };
  const position: Vec3 = [input.position[0] as number, input.position[1] as number, input.position[2] as number];
  let size: Vec3;
  let low: Vec3;
  let high: Vec3;
  let extra: Pick<RawPart, 'topRadius' | 'mesh'> = {};
  switch (input.shape) {
    case 'box': {
      if (input.lengthMm === undefined) return missing('lengthMm');
      if (input.widthMm === undefined) return missing('widthMm');
      if (input.heightMm === undefined) return missing('heightMm');
      size = [input.lengthMm, input.widthMm, input.heightMm];
      [low, high] = [
        [-size[0] / 2, -size[1] / 2, -size[2] / 2],
        [size[0] / 2, size[1] / 2, size[2] / 2],
      ];
      break;
    }
    case 'cylinder': {
      if (input.diameterMm === undefined) return missing('diameterMm');
      if (input.heightMm === undefined) return missing('heightMm');
      size = [input.diameterMm, input.diameterMm, input.heightMm];
      [low, high] = [
        [-size[0] / 2, -size[1] / 2, -size[2] / 2],
        [size[0] / 2, size[1] / 2, size[2] / 2],
      ];
      break;
    }
    case 'cone': {
      if (input.bottomDiameterMm === undefined) return missing('bottomDiameterMm');
      if (input.topDiameterMm === undefined) return missing('topDiameterMm');
      if (input.heightMm === undefined) return missing('heightMm');
      size = [input.bottomDiameterMm, input.bottomDiameterMm, input.heightMm];
      const reach = Math.max(input.bottomDiameterMm, input.topDiameterMm) / 2;
      [low, high] = [
        [-reach, -reach, 0],
        [reach, reach, input.heightMm],
      ];
      extra = { topRadius: input.topDiameterMm / 2 };
      break;
    }
    case 'dish': {
      if (input.diameterMm === undefined) return missing('diameterMm');
      if (input.depthMm === undefined) return missing('depthMm');
      size = [input.diameterMm, input.diameterMm, input.depthMm];
      [low, high] = [
        [-size[0] / 2, -size[1] / 2, 0],
        [size[0] / 2, size[1] / 2, input.depthMm],
      ];
      break;
    }
    case 'mesh': {
      if (input.source === undefined) return missing('source');
      const source = Object.hasOwn(doc.entities, input.source) ? doc.entities[input.source] : undefined;
      if (source === undefined || !is3D(source) || isDerivedEntity(doc, source.id, ctx))
        return {
          code: 'EQP_SHAPE_UNKNOWN',
          error: `${input.source} is not an imported 3D body (2D shapes and derived geometry are refused)`,
          path: `${at}.source`,
        };
      const { min, max } = entityBoundsInDoc(doc, source);
      const centre = [0, 1, 2].map((axis) => toMm(doc, ((min[axis] as number) + (max[axis] as number)) / 2));
      const mesh = frameMesh(entityToTriangles(source, doc), (vertex) => [
        toMm(doc, vertex[0]) - (centre[0] as number),
        toMm(doc, vertex[1]) - (centre[1] as number),
        toMm(doc, vertex[2]) - (centre[2] as number),
      ]);
      budget.triangles += mesh === null ? 0 : mesh.indices.length / 3;
      if (mesh === null || budget.triangles > MAX_BODY_TRIANGLES)
        return {
          code: 'EQP_SHAPE_UNKNOWN',
          error: `${input.source} has no mesh, or the mesh parts exceed ${MAX_BODY_TRIANGLES} triangles together`,
          path: `${at}.source`,
        };
      const xs = [0, 1, 2].map((axis) => mesh.positions.filter((_value, k) => k % 3 === axis));
      [low, high] = [
        [minOf(xs[0] as number[]), minOf(xs[1] as number[]), minOf(xs[2] as number[])],
        [maxOf(xs[0] as number[]), maxOf(xs[1] as number[]), maxOf(xs[2] as number[])],
      ];
      size = [high[0] - low[0], high[1] - low[1], high[2] - low[2]];
      if (!size.every((value) => value > 0))
        return { code: 'EQP_SHAPE_UNKNOWN', error: `${input.source} has no volume`, path: `${at}.source` };
      extra = { mesh };
      break;
    }
  }
  const corners: Vec3[] = [low[0], high[0]].flatMap((x) =>
    [low[1], high[1]].flatMap((y) => [low[2], high[2]].map((z): Vec3 => applyEulerXYZ([x, y, z], [0, 0, 0], rotation))),
  );
  const bounds = {
    min: [0, 1, 2].map((axis) => (position[axis] as number) + minOf(corners.map((corner) => corner[axis] as number))) as unknown as Vec3,
    max: [0, 1, 2].map((axis) => (position[axis] as number) + maxOf(corners.map((corner) => corner[axis] as number))) as unknown as Vec3,
  };
  return {
    part,
    label,
    shape: input.shape,
    center: position,
    size,
    ...(input.rotationDeg === undefined ? {} : { rotationDeg: [input.rotationDeg[0], input.rotationDeg[1], input.rotationDeg[2]] as Vec3 }),
    ...extra,
    bounds,
  };
}

/**
 * @affects creates 1 equipment element (plant template 'assembly', type designed) plus one derived body per part (boxes, cylinders, revolved cones and dishes, meshes) and its nozzles on layer Q-EQPM tagged element:<id>; service ports in systems.ports
 * @invariant parts and ports are authored in one design frame (mm, any origin); the equipment frame origin moves to the plan middle of the parts' bounds at their lowest point (data.frameOffsetMm), parts keep their rotation, nozzles are free locations; the size, clash box and weight follow the parts' bounds and weightKg
 * @invariant display-mesh: a mesh part is the source entity's stored display mesh, welded and frozen at creation (no exact re-tessellation); at most 20000 triangles over all mesh parts
 * @failure duplicate tag, a part missing the fields of its shape, a mesh source that is unknown / 2D / derived / without mesh, duplicate port marks, a piping port without size.dn, unknown rating / DN, a service port refused -> coded refusal with the param path; nothing is changed on refusal
 */
export const addDesignedEquipment = defineCommand({
  name: 'add_designed_equipment',
  description:
    'Compose tagged equipment from several shapes (Place Shape + Place Nozzle): parts [{ shape box | cylinder | cone | dish | mesh, position, rotationDeg?, size fields }] in one design frame (mm, any origin), each with its own position and ' +
    'rotation; cone is a cone or frustum (bottomDiameterMm, topDiameterMm, heightMm), dish a dished head (diameterMm, depthMm), mesh the surface of an existing 3D entity (source). ports [{ mark, discipline, position, direction, size }] in the same ' +
    'frame: piping = flange nozzles (size.dn, optional size.rating; listed by equipment_ports as "<tag>:<mark>"), hvac / cableway / conduit / foundation = service ports (add_equipment_port; hvac and conduit need a section, a foundation port may give boltHoles [x, y]). ' +
    "location is the plan position of the middle of the parts' plan bounding box; the equipment frame origin moves there and to the lowest point of the parts (data.frameOffsetMm tells the shift, so later add_nozzle / add_equipment_port positions are in the shifted frame). " +
    "The size, clash box, floor load and weight follow the parts' rotated bounds and weightKg (vendor / design weight; none is assumed); rotating marks machinery for the foundation mass ratio. The body is read-only and re-derived like every template; " +
    'update_equipment_parameters refuses it (recreate it). Returns elementId, tag, parts, ports (all port ids), servicePorts, frameOffsetMm, defaulted[], weightKg, size. Dimensions in mm, location / clearance in document units.',
  annotations: { readsMeshTriangles: true },
  params: z.object({
    ...assemblyShape,
    location: locationParam("the middle of the parts' plan bounding box"),
    parts: z.array(partSchema).min(1).max(MAX_PARTS).describe(`The shapes of the equipment (1..${MAX_PARTS}).`),
    ports: z
      .array(portSchema)
      .optional()
      .describe('Connection ports: piping nozzles and service ports, positions in the design frame, mm.'),
    rotating: z.boolean().optional().describe('True for rotating machinery (the foundation mass ratio check applies). Default false.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, path: string): CommandResult =>
      refuse(doc, 'add_designed_equipment', code, message, [], [path]);
    const budget = { triangles: 0 };
    const parts: RawPart[] = [];
    for (const [index, input] of params.parts.entries()) {
      const made = rawPart(doc, ctx, input, index, budget);
      if ('code' in made) return fail(made.code, made.error, made.path);
      parts.push(made);
    }
    const origin = assemblyOrigin(parts);
    const collected = pipingPorts(
      params.ports ?? [],
      (position) => [position[0] as number, position[1] as number, position[2] as number],
      'designed',
    );
    if ('error' in collected) return fail(collected.code, collected.error, collected.path);
    const defaulted: string[] = [];
    const ratings = [...collected.ratings];
    const result = commitAssembly(
      doc,
      'add_designed_equipment',
      params,
      {
        type: 'designed',
        parts,
        nozzles: collected.piping,
        parameters: { parts: parts.length },
        rotating: params.rotating ?? false,
        rating: ratings[0] ?? ratingOf(params, defaulted),
        weightKg: params.weightKg,
        defaulted,
      },
      ({ tag }) => `${tag} designed equipment of ${parts.length} part(s), ${collected.piping.length} nozzle(s)`,
      { frameOffsetMm: origin },
    );
    if (result.rejected === true) return result;
    const element = findEquipment(getBuilding(result.document), params.tag.trim());
    if (element === undefined) return fail('EQP_PARAM_INVALID', 'the equipment was not created', 'tag');
    const added = addServicePorts(
      result.document,
      element,
      params.ports ?? [],
      (position) => [0, 1, 2].map((axis) => fromMm(doc, (position[axis] as number) - (origin[axis] as number))),
      (hole) => [(hole[0] as number) - origin[0], (hole[1] as number) - origin[1]],
    );
    if ('code' in added) return fail(added.code, added.error, added.path);
    const data = result.data as { ports?: string[] };
    return {
      ...result,
      document: added.document,
      affected: [...result.affected, ...added.recordIds],
      summary: `${result.summary} Service ports: ${added.ids.length === 0 ? 'none' : added.ids.join(', ')}.`,
      data: { ...(result.data as object), ports: [...(data.ports ?? []), ...added.ids], servicePorts: added.ids },
    };
  },
});
