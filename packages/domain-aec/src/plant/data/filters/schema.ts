/** Zod shapes of stored object filters: the one source of the load validator and of the define_object_filter parameters. */

import { z } from '@core/commands/schema';
import {
  COMPOUND_OPERATORS,
  FILTER_ID,
  FILTER_OPS,
  MAX_COMPOUND_MEMBERS,
  MAX_CONDITIONS,
  MAX_IN_VALUES,
  MAX_SET_OBJECTS,
  MAX_TEXT,
} from './model';

const scalar = z.union([z.string().max(MAX_TEXT), z.number().finite(), z.boolean(), z.null()]);
const argValue = z.union([scalar, z.array(scalar).max(MAX_IN_VALUES)]);
const field = z.string().min(1).max(MAX_TEXT);
const filterId = z.string().regex(FILTER_ID);

export const conditionSchema = z.object({
  field: field.describe(
    'What to test: a plant class property name (Diameter, Material, ...) or a built-in: class (the class or an ancestor), kind (the model object category: equipment, pipe, routedLine, ...), tag, hierarchy (path prefix S1/P1/U10), system (code or name of a system node above the object), space (name or id of a space the object centre lies in), discipline (owner set by set_discipline_owner).',
  ),
  op: z
    .enum(FILTER_OPS)
    .describe(
      'eq, ne, lt, le, gt, ge (numbers or text), in (value is a list), contains / starts_with (text), exists (the field has a value; no value).',
    ),
  value: z
    .union([scalar, z.array(scalar).max(MAX_IN_VALUES)])
    .optional()
    .describe('The comparison value; a list for in; omitted for exists.'),
});

export const askSchema = z.object({
  param: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)
    .describe('Name of the answer in the args of apply_object_filter (a letter, then letters, digits, _; at most 32).'),
  field: field.describe('The field the answer is compared with (same names as a condition field).'),
  op: z.enum(FILTER_OPS).describe('Operator applied to the answer (not exists).'),
  prompt: z.string().max(MAX_TEXT).optional().describe('Question shown to whoever fills the answer.'),
});

const base = { id: filterId, name: z.string().min(1).max(MAX_TEXT) };

export const storedFilterSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('simple'), conditions: z.array(conditionSchema).min(1).max(MAX_CONDITIONS) }),
  z.object({
    ...base,
    kind: z.literal('asking'),
    conditions: z.array(conditionSchema).max(MAX_CONDITIONS),
    asks: z.array(askSchema).min(1).max(MAX_CONDITIONS),
  }),
  z.object({
    ...base,
    kind: z.literal('compound'),
    operator: z.enum(COMPOUND_OPERATORS),
    filterIds: z.array(filterId).min(1).max(MAX_COMPOUND_MEMBERS),
  }),
]);

export const storedSetSchema = z.object({
  id: filterId,
  name: z.string().min(1).max(MAX_TEXT),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('objects'), objectIds: z.array(z.string().max(MAX_TEXT)).max(MAX_SET_OBJECTS) }),
    z.object({ kind: z.literal('filter'), filterId, args: z.record(z.string(), argValue) }),
  ]),
});

export const storeSchema = z.object({
  filters: z.record(z.string(), storedFilterSchema),
  filterOrder: z.array(z.string()),
  selectSets: z.record(z.string(), storedSetSchema),
  selectSetOrder: z.array(z.string()),
});
