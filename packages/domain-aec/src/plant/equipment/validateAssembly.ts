/** Load-time checks of the `assembly` template (persistence boundary, see `validatePlant`): types, parts, weight and the child tags of a skid. */

import { appendAll } from '@lib/appendAll';
import { isFiniteNumber, isPositiveNumber } from '@lib/isFiniteNumber';
import { isRecord } from '@lib/isRecord';
import { isVec3 } from '@lib/vec3';
import { ASSEMBLY_TYPES } from './plantData';

function partErrors(part: unknown, at: string): string[] {
  if (!isRecord(part)) return [`${at} must be an object`];
  const errors: string[] = [];
  if (typeof part['part'] !== 'string' || part['part'] === '') errors.push(`${at}.part must be a non-empty string`);
  if (typeof part['label'] !== 'string') errors.push(`${at}.label must be a string`);
  if (part['shape'] !== 'box' && part['shape'] !== 'cylinder') errors.push(`${at}.shape must be box or cylinder`);
  if (!isVec3(part['center'])) errors.push(`${at}.center must be [x, y, z]`);
  const size = part['size'];
  if (!isVec3(size) || !size.every((value) => isPositiveNumber(value))) errors.push(`${at}.size must be three numbers > 0`);
  else if (part['shape'] === 'cylinder' && size[0] !== size[1]) errors.push(`${at}.size: a cylinder is round, size[0] must equal size[1]`);
  return errors;
}

export function assemblyErrors(template: Record<string, unknown>, at: string): string[] {
  const errors: string[] = [];
  if (!ASSEMBLY_TYPES.some((type) => type === template['type'])) errors.push(`${at}.type must be one of ${ASSEMBLY_TYPES.join(', ')}`);
  const parts = template['parts'];
  if (!Array.isArray(parts)) errors.push(`${at}.parts must be an array`);
  else if (parts.length === 0) errors.push(`${at}.parts must not be empty`);
  else parts.forEach((part, index) => appendAll(errors, partErrors(part, `${at}.parts.${index}`)));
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
