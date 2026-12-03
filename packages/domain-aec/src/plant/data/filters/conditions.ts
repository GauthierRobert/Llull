/**
 * Conditions of object filters (S3P-CPY-04): which values a field of a plant object has, whether a condition holds, and whether a condition (or an ask answered
 * with a value) is well formed. Pure.
 * @invariant a condition holds when ANY value of the field satisfies it (a hierarchy path has one value per prefix, a system / space several), `ne` is the negation of `eq`
 */

import type { CadDocument } from '@core/model/types';
import { ancestry, pathOf } from '../hierarchy';
import { resolvedOrNull } from '../classes';
import { getPlantData, own, type PlantObject, type PlantValue } from '../model';
import { elementOf } from '../providers';
import { getCoordination, ownerOf, ownershipOf } from '../../../systems/coordination/model';
import { spaceMembership } from './spaceMembership';
import { BUILTIN_FIELDS, FILTER_OPS, MAX_IN_VALUES, type BuiltinField, type ConditionValue, type FilterOp } from './model';

const isBuiltin = (field: string): field is BuiltinField => (BUILTIN_FIELDS as readonly string[]).includes(field);

/** Evaluation context of one document: the lazily built space membership. */
export interface FieldContext {
  readonly doc: CadDocument;
  spaces?: ReadonlyMap<string, readonly string[]>;
}

/** The values `field` has on `object` (empty when it has none). */
export function fieldValues(context: FieldContext, object: PlantObject, field: string): PlantValue[] {
  const { doc } = context;
  const data = getPlantData(doc);
  const targetId = object.target.kind === 'reserved' ? object.id : object.target.id;
  if (!isBuiltin(field)) {
    const value = own(object.properties, field);
    return value === undefined || value === null ? [] : [value];
  }
  switch (field) {
    case 'class':
      return [...(resolvedOrNull(data, object.className)?.chain ?? [object.className])];
    case 'kind':
      return [object.target.kind === 'reserved' ? 'reserved' : (elementOf(doc, object.target)?.element.category ?? 'orphan')];
    case 'tag':
      return [object.tag];
    case 'hierarchy': {
      const codes = pathOf(data, object.hierarchyId).split('/');
      return codes.map((_, k) => codes.slice(0, k + 1).join('/'));
    }
    case 'system':
      return ancestry(data, object.hierarchyId).flatMap((node) => (node.kind === 'system' ? [node.code, node.name] : []));
    case 'space':
      context.spaces ??= spaceMembership(doc);
      return [...(context.spaces.get(targetId) ?? [])];
    case 'discipline': {
      const owner = ownerOf(ownershipOf(getCoordination(doc)), targetId);
      return owner === undefined ? [] : [owner];
    }
  }
}

/** Does a value `actual` satisfy `op expected`? */
function satisfies(actual: PlantValue, op: FilterOp, expected: ConditionValue | undefined): boolean {
  if (op === 'exists') return actual !== null;
  if (op === 'in') return Array.isArray(expected) && expected.includes(actual);
  if (expected === undefined || Array.isArray(expected) || expected === null || actual === null) return false;
  const wanted = expected as string | number | boolean;
  switch (op) {
    case 'eq':
      return actual === wanted;
    case 'ne':
      return actual !== wanted;
    case 'contains':
      return typeof actual === 'string' && typeof wanted === 'string' && actual.includes(wanted);
    case 'starts_with':
      return typeof actual === 'string' && typeof wanted === 'string' && actual.startsWith(wanted);
    default: {
      if (typeof actual === 'boolean' || typeof wanted === 'boolean' || typeof actual !== typeof wanted) return false;
      const [a, b] = [actual as number, wanted as number];
      return op === 'lt' ? a < b : op === 'le' ? a <= b : op === 'gt' ? a > b : a >= b;
    }
  }
}

/** Whether the values of a field satisfy `op expected`; `ne` holds when no value equals (also when there is none). */
export function conditionHolds(values: readonly PlantValue[], op: FilterOp, expected: ConditionValue | undefined): boolean {
  if (op === 'ne') return !values.some((value) => value === expected);
  return values.some((value) => satisfies(value, op, expected));
}

const isScalar = (value: unknown): value is PlantValue =>
  value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

/** Why `op` cannot take `value` (undefined = not given), or null: the check of define_object_filter conditions and of the answers of an asking filter. */
export function valueProblem(op: FilterOp, value: ConditionValue | undefined): string | null {
  if (!(FILTER_OPS as readonly string[]).includes(op)) return `unknown operator ${op}`;
  if (op === 'exists') return value === undefined ? null : 'exists takes no value';
  if (value === undefined) return `${op} needs a value`;
  if (op === 'in')
    return Array.isArray(value) && value.length > 0 && value.length <= MAX_IN_VALUES && value.every(isScalar)
      ? null
      : `in needs a list of 1 to ${MAX_IN_VALUES} texts / numbers / booleans`;
  if (Array.isArray(value) || value === null || !isScalar(value)) return `${op} needs one text, number or boolean`;
  if ((op === 'contains' || op === 'starts_with') && typeof value !== 'string') return `${op} needs a text`;
  if ((op === 'lt' || op === 'le' || op === 'gt' || op === 'ge') && typeof value === 'boolean') return `${op} compares numbers or text`;
  return null;
}

/** Whether `field` can be tested: a built-in or a property of at least one class of the document. */
export function fieldKnown(doc: CadDocument, field: string): boolean {
  if (isBuiltin(field)) return true;
  const data = getPlantData(doc);
  return data.classOrder.some((name) => resolvedOrNull(data, name)?.properties.some((definition) => definition.name === field) === true);
}
