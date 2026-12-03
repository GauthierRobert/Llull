/**
 * Stored object filters and select sets (plant 08 DAT, gap 12 S3P-CPY-04): the S3D simple / asking / compound filters and select sets over plant objects, kept in
 * `plant.data.objectFilters`. A filter is a recipe, not a list: it is evaluated against the current document on every use, so it never goes stale; a compound
 * filter and a select set name other records by id.
 * @invariant references are by id; compounds are acyclic and at most MAX_FILTER_DEPTH deep (enforced by define_object_filter and by the load validator)
 */

/** A scalar a condition or an answer holds (the same set as the plant property values; spelled here so the plant data model can import this file). */
type PlantValue = string | number | boolean | null;

export const FILTER_KINDS = ['simple', 'asking', 'compound'] as const;
export type FilterKind = (typeof FILTER_KINDS)[number];

export const FILTER_OPS = ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'in', 'contains', 'starts_with', 'exists'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const COMPOUND_OPERATORS = ['and', 'or', 'not'] as const;
export type CompoundOperator = (typeof COMPOUND_OPERATORS)[number];

/** Built-in fields of a condition; any other field names a property of a plant class. */
export const BUILTIN_FIELDS = ['class', 'kind', 'tag', 'hierarchy', 'system', 'space', 'discipline'] as const;
export type BuiltinField = (typeof BUILTIN_FIELDS)[number];

export type ConditionValue = PlantValue | readonly PlantValue[];

export interface FilterCondition {
  readonly field: string;
  readonly op: FilterOp;
  /** Absent only for `exists`. */
  readonly value?: ConditionValue;
}

/** A condition of an asking filter whose value is given when the filter is applied, under the name `param`. */
export interface FilterAsk {
  readonly param: string;
  readonly field: string;
  readonly op: FilterOp;
  readonly prompt?: string;
}

interface FilterBase {
  readonly id: string;
  readonly name: string;
}

export interface SimpleFilter extends FilterBase {
  readonly kind: 'simple';
  /** All conditions must hold. */
  readonly conditions: readonly FilterCondition[];
}

export interface AskingFilter extends FilterBase {
  readonly kind: 'asking';
  readonly conditions: readonly FilterCondition[];
  readonly asks: readonly FilterAsk[];
}

export interface CompoundFilter extends FilterBase {
  readonly kind: 'compound';
  readonly operator: CompoundOperator;
  /** Ids of other filters: `not` has exactly one, `and` / `or` at least two. */
  readonly filterIds: readonly string[];
}

export type ObjectFilter = SimpleFilter | AskingFilter | CompoundFilter;

/** A select set: a fixed list of plant objects, or a filter applied (with its answers) at every read. */
export type SelectSetSource =
  | { readonly kind: 'objects'; readonly objectIds: readonly string[] }
  | { readonly kind: 'filter'; readonly filterId: string; readonly args: Readonly<Record<string, PlantValue>> };

export interface SelectSet {
  readonly id: string;
  readonly name: string;
  readonly source: SelectSetSource;
}

export interface ObjectFilterStore {
  readonly filters: Readonly<Record<string, ObjectFilter>>;
  readonly filterOrder: readonly string[];
  readonly selectSets: Readonly<Record<string, SelectSet>>;
  readonly selectSetOrder: readonly string[];
}

export const EMPTY_FILTER_STORE: ObjectFilterStore = { filters: {}, filterOrder: [], selectSets: {}, selectSetOrder: [] };

/** Bounds shared by the commands and the load validator. */
export const FILTER_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const RESERVED_IDS: ReadonlySet<string> = new Set(['constructor', '__proto__', 'prototype']);
/** Whether `id` can name a filter or a select set (the pattern, and not a name an object key must never take). */
export const validId = (id: string): boolean => FILTER_ID.test(id) && !RESERVED_IDS.has(id);
export const MAX_FILTERS = 1000;
export const MAX_SELECT_SETS = 1000;
export const MAX_CONDITIONS = 50;
export const MAX_COMPOUND_MEMBERS = 50;
export const MAX_FILTER_DEPTH = 16;
export const MAX_SET_OBJECTS = 100000;
export const MAX_IN_VALUES = 200;
export const MAX_TEXT = 200;
