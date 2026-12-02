/** Load-time checks of the `assembly` template (persistence boundary, see `validatePlant`): types, parts, weight and the child tags of a skid. */

import { appendAll } from '@lib/appendAll';
import { isFiniteNumber, isPositiveNumber } from '@lib/isFiniteNumber';
import { isRecord } from '@lib/isRecord';
import { isVec3 } from '@lib/vec3';
import { ASSEMBLY_TYPES } from './plantData';

const SHAPES: readonly string[] = ['box', 'cylinder', 'cone', 'dish', 'mesh'];

function partErrors(part: unknown, at: string): string[] {
  if (!isRecord(part)) return [`${at} must be an object`];
  const errors: string[] = [];
  if (typeof part['part'] !== 'string' || part['part'] === '') errors.push(`${at}.part must be a non-empty string`);
  if (part['envelope'] !== undefined && part['envelope'] !== true) errors.push(`${at}.envelope must be true when given`);
  if (typeof part['label'] !== 'string') errors.push(`${at}.label must be a string`);
  if (!SHAPES.includes(String(part['shape']))) errors.push(`${at}.shape must be one of ${SHAPES.join(', ')}`);
  if (!isVec3(part['center'])) errors.push(`${at}.center must be [x, y, z]`);
  const size = part['size'];
  if (!isVec3(size) || !size.every((value) => isPositiveNumber(value))) errors.push(`${at}.size must be three numbers > 0`);
  else if (part['shape'] === 'cylinder' && (part['axis'] === 'x' ? size[1] !== size[2] : size[0] !== size[1]))
    errors.push(`${at}.size: a cylinder is round (vertical: size[0] = size[1]; axis x: size[1] = size[2])`);
  if (part['axis'] !== undefined && !(part['axis'] === 'x' && part['shape'] === 'cylinder'))
    errors.push(`${at}.axis must be "x" on a cylinder`);
  if (part['rotationDeg'] !== undefined && !(isVec3(part['rotationDeg']) && part['rotationDeg'].every((value) => isFiniteNumber(value))))
    errors.push(`${at}.rotationDeg must be three finite numbers`);
  const top = part['topRadius'];
  if (top !== undefined && !(part['shape'] === 'cone' && isFiniteNumber(top) && top >= 0))
    errors.push(`${at}.topRadius must be a number >= 0 on a cone`);
  if (part['shape'] === 'mesh') appendAll(errors, meshErrors(part['mesh'], `${at}.mesh`));
  else if (part['mesh'] !== undefined) errors.push(`${at}.mesh belongs to a mesh part`);
  const bounds = part['bounds'];
  if (bounds !== undefined) {
    const [low, high] = isRecord(bounds) ? [bounds['min'], bounds['max']] : [undefined, undefined];
    const sound =
      isVec3(low) && isVec3(high) && low.every((value, axis) => isFiniteNumber(value) && isFiniteNumber(high[axis]) && value <= high[axis]);
    if (!sound) errors.push(`${at}.bounds must be { min, max } with finite min <= max`);
  }
  return errors;
}

/** Most triangles a stored body mesh may hold (a hostile file cannot make regeneration unbounded). */
const MAX_MESH_TRIANGLES = 20000;

function meshErrors(mesh: unknown, at: string): string[] {
  if (!isRecord(mesh) || !Array.isArray(mesh['positions']) || !Array.isArray(mesh['indices']))
    return [`${at} needs positions and indices arrays`];
  const { positions, indices } = mesh;
  if (positions.length % 3 !== 0 || positions.length > 9 * MAX_MESH_TRIANGLES || !positions.every((value) => isFiniteNumber(value)))
    return [`${at}.positions must be a multiple of 3 finite numbers, at most ${9 * MAX_MESH_TRIANGLES} (3 vertices per triangle)`];
  if (indices.length % 3 !== 0 || indices.length > 3 * MAX_MESH_TRIANGLES)
    return [`${at}.indices must be triangles, at most ${MAX_MESH_TRIANGLES}`];
  const count = positions.length / 3;
  return indices.every((index) => Number.isInteger(index) && index >= 0 && index < count)
    ? []
    : [`${at}.indices must be vertex numbers of the positions`];
}

export function assemblyErrors(template: Record<string, unknown>, at: string): string[] {
  const errors: string[] = [];
  if (!ASSEMBLY_TYPES.some((type) => type === template['type'])) errors.push(`${at}.type must be one of ${ASSEMBLY_TYPES.join(', ')}`);
  const parts = template['parts'];
  if (!Array.isArray(parts)) errors.push(`${at}.parts must be an array`);
  else if (parts.length === 0) errors.push(`${at}.parts must not be empty`);
  else parts.forEach((part, index) => appendAll(errors, partErrors(part, `${at}.parts.${index}`)));
  const meshes = [template['mesh'], ...(Array.isArray(parts) ? parts.map((part) => (isRecord(part) ? part['mesh'] : undefined)) : [])];
  const triangles = meshes.reduce<number>(
    (sum, mesh) => sum + (isRecord(mesh) && Array.isArray(mesh['indices']) ? mesh['indices'].length / 3 : 0),
    0,
  );
  if (triangles > MAX_MESH_TRIANGLES) errors.push(`${at}: the meshes hold ${triangles} triangles together, at most ${MAX_MESH_TRIANGLES}`);
  const mesh = template['mesh'];
  if (mesh !== undefined) appendAll(errors, meshErrors(mesh, `${at}.mesh`));
  const parameters = template['parameters'];
  if (!isRecord(parameters)) errors.push(`${at}.parameters must be an object`);
  else
    for (const [name, value] of Object.entries(parameters))
      if (typeof value !== 'string' && typeof value !== 'boolean' && !isFiniteNumber(value))
        errors.push(`${at}.parameters.${name} must be a string, boolean or finite number`);
  if (template['sourceEntityId'] !== undefined && typeof template['sourceEntityId'] !== 'string')
    errors.push(`${at}.sourceEntityId must be a string`);
  if (typeof template['rotating'] !== 'boolean') errors.push(`${at}.rotating must be a boolean`);
  const weight = template['weightKg'];
  if (weight !== undefined && !(isFiniteNumber(weight) && weight > 0)) errors.push(`${at}.weightKg must be a number > 0`);
  const children = template['children'];
  if (children !== undefined && !(Array.isArray(children) && children.every((tag) => typeof tag === 'string')))
    errors.push(`${at}.children must be an array of tags`);
  if (!Array.isArray(template['defaulted']) || !template['defaulted'].every((name) => typeof name === 'string'))
    errors.push(`${at}.defaulted must be an array of strings`);
  return errors;
}
