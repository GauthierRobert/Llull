/**
 * `{ "$fromStep": "<alias>", "path": "a.b.0" }` plan binding (TR-SCN-03): a param value that resolves, when the target step runs, to a deep copy
 * of the `data` an EARLIER step with `as: "<alias>"` returned. Substituted before the target command's zod validation. The value is FROZEN
 * into the recorded step (its paths in `literalPaths`, so replay never reads it as `$alias` / `=expr`), so replay never re-runs the query.
 */

import { isRecord } from '../../lib/isRecord';
import { isLiteralWrapper, wrapLiteral } from '../../lib/literalValue';

/** Longest `path` text and most segments the binding accepts. */
export const MAX_FROM_STEP_PATH_CHARS = 200;
export const MAX_FROM_STEP_PATH_SEGMENTS = 16;
/** Largest bound value (JSON characters, counted while copying) and deepest nesting. */
export const MAX_FROM_STEP_VALUE_CHARS = 65536;
const MAX_FROM_STEP_DEPTH = 64;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface FromStepRef {
  alias: string;
  path: string;
}

/** `data` of the earlier steps, by their `as` alias (no prototype). */
export type StepDataBindings = Record<string, unknown>;

export const newStepDataBindings = (): StepDataBindings => Object.create(null) as StepDataBindings;

/** An own-property copy of `data` that is still prototype-free (an alias such as `toString` or `__proto__` is an ordinary key). */
export const copyStepDataBindings = (data: StepDataBindings): StepDataBindings => Object.assign(newStepDataBindings(), data);

/** The reference a value spells (`{ $fromStep: string, path?: string }` and nothing else), else null. */
export function asFromStepRef(value: unknown): FromStepRef | null {
  if (!isRecord(value) || !('$fromStep' in value)) return null;
  const alias = value['$fromStep'];
  const path = value['path'];
  const keys = Object.keys(value);
  if (typeof alias !== 'string' || keys.some((key) => key !== '$fromStep' && key !== 'path')) return null;
  if (path !== undefined && typeof path !== 'string') return null;
  return { alias, path: path ?? '' };
}

/** Why `path` can never resolve (too long, too deep, empty or prototype segment), else null. */
export function pathIssue(path: string): string | null {
  if (path === '') return null;
  if (path.length > MAX_FROM_STEP_PATH_CHARS) return `path longer than ${MAX_FROM_STEP_PATH_CHARS} characters`;
  const segments = path.split('.');
  if (segments.length > MAX_FROM_STEP_PATH_SEGMENTS) return `path deeper than ${MAX_FROM_STEP_PATH_SEGMENTS} segments`;
  const bad = segments.find((segment) => segment === '' || FORBIDDEN_KEYS.has(segment));
  return bad === undefined ? null : `path segment "${bad}" is not allowed`;
}

/** Reads `path` (dotted, numeric array indices) out of `data`; `error` names why not. */
function readPath(data: unknown, path: string): { value: unknown; error: string | null } {
  const issue = pathIssue(path);
  if (issue !== null) return { value: undefined, error: issue };
  if (path === '') return { value: data, error: null };
  let node: unknown = data;
  for (const segment of path.split('.')) {
    if (Array.isArray(node)) node = /^\d+$/.test(segment) ? node[Number(segment)] : undefined;
    else node = isRecord(node) && Object.hasOwn(node, segment) ? node[segment] : undefined;
    if (node === undefined) return { value: undefined, error: `nothing at "${segment}"` };
  }
  return { value: node, error: null };
}

interface CopyBudget {
  left: number;
  reason: string | null;
}

const isPlainObject = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/** Deep copy of JSON-like data: only arrays and plain objects are copied (others, and values over the size / depth bound, set `budget.reason`). */
function copyData(value: unknown, budget: CopyBudget, depth = 0): unknown {
  if (budget.reason !== null) return undefined;
  budget.left -= typeof value === 'string' ? value.length + 2 : 8;
  if (budget.left < 0) {
    budget.reason = `value larger than ${MAX_FROM_STEP_VALUE_CHARS} characters`;
    return undefined;
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object' || (!Array.isArray(value) && !isPlainObject(value))) {
    budget.reason = `value of type ${typeof value === 'object' ? (value.constructor?.name ?? 'object') : typeof value} is not plain data`;
    return undefined;
  }
  if (depth >= MAX_FROM_STEP_DEPTH) {
    budget.reason = `value nested deeper than ${MAX_FROM_STEP_DEPTH} levels`;
    return undefined;
  }
  if (Array.isArray(value)) return value.map((item) => copyData(item === undefined ? null : item, budget, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    budget.left -= key.length + 3;
    if (item !== undefined) out[key] = copyData(item, budget, depth + 1);
  }
  return out;
}

export function resolveFromStepRef(ref: FromStepRef, data: StepDataBindings): { value: unknown; error: string | null } {
  const where = `$fromStep "${ref.alias}" path "${ref.path}"`;
  if (!Object.hasOwn(data, ref.alias))
    return { value: undefined, error: `${where}: no earlier step with alias "${ref.alias}" returned data` };
  const read = readPath(data[ref.alias], ref.path);
  if (read.error !== null) return { value: undefined, error: `${where}: ${read.error}` };
  const budget: CopyBudget = { left: MAX_FROM_STEP_VALUE_CHARS, reason: null };
  const value = copyData(read.value, budget);
  return budget.reason === null ? { value, error: null } : { value: undefined, error: `${where}: ${budget.reason}` };
}

/** Resolved references of one step, so a reference used in both the recorded and the executed params is read and copied once. */
export type FromStepCache = Map<string, { value: unknown; error: string | null }>;

/**
 * `value` with every `$fromStep` reference (nested objects / arrays walked) replaced by the bound copy; the first failure is `error`.
 * @invariant every bound value is wrapped in `{ $literal }` (`unwrapLiterals` right before the command runs; `literalPathsOf` lists the wrappers for `FeatureStep.literalPaths`)
 * @invariant the same reference is returned when `value` holds no `$fromStep`
 */
export function substituteFromStep(
  value: unknown,
  data: StepDataBindings,
  cache: FromStepCache = new Map(),
): { value: unknown; error: string | null } {
  if (isLiteralWrapper(value)) return { value, error: null };
  const ref = asFromStepRef(value);
  if (ref) {
    const key = JSON.stringify([ref.alias, ref.path]);
    const resolved = cache.get(key) ?? resolveFromStepRef(ref, data);
    cache.set(key, resolved);
    if (resolved.error !== null) return resolved;
    return { value: wrapLiteral(resolved.value), error: null };
  }
  if (!Array.isArray(value) && !isRecord(value)) return { value, error: null };
  let error: string | null = null;
  let changed = false;
  const visit = (item: unknown): unknown => {
    if (error !== null) return item;
    const inner = substituteFromStep(item, data, cache);
    error = inner.error;
    changed ||= inner.value !== item;
    return inner.value;
  };
  const out = Array.isArray(value) ? value.map(visit) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
  if (error !== null) return { value: undefined, error };
  return { value: changed ? out : value, error: null };
}

/** Every `$fromStep` reference inside `value` (validate mode). */
export function fromStepRefs(value: unknown, into: FromStepRef[] = []): FromStepRef[] {
  if (isLiteralWrapper(value)) return into;
  const ref = asFromStepRef(value);
  if (ref) into.push(ref);
  else if (Array.isArray(value)) for (const item of value) fromStepRefs(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) fromStepRefs(item, into);
  return into;
}

/** Key paths of every `$fromStep` reference inside `value` (validate mode drops zod issues found under them). */
export function fromStepLocations(value: unknown, at: (string | number)[] = [], into: (string | number)[][] = []): (string | number)[][] {
  if (isLiteralWrapper(value)) return into;
  if (asFromStepRef(value)) into.push(at);
  else if (Array.isArray(value)) value.forEach((item, i) => fromStepLocations(item, [...at, i], into));
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) fromStepLocations(item, [...at, key], into);
  return into;
}

/**
 * `value` with every reference to an alias bound outside (not in `inner`) replaced by the data it resolves to; others
 * (re-resolved on replay) stay.
 */
export function freezeFromStep(value: unknown, inner: ReadonlySet<string>, data: StepDataBindings): unknown {
  if (isLiteralWrapper(value)) return value;
  const ref = asFromStepRef(value);
  if (ref) {
    if (inner.has(ref.alias)) return value;
    const resolved = substituteFromStep(value, data);
    return resolved.error === null ? resolved.value : value;
  }
  if (Array.isArray(value)) return value.map((item) => freezeFromStep(item, inner, data));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, freezeFromStep(item, inner, data)]));
  return value;
}

/** Sets `value` at `segments` below `root`, creating arrays for numeric segments (`null` fills the gaps) and objects otherwise. */
function insertAt(root: unknown, segments: string[], value: unknown): unknown {
  const [head, ...rest] = segments;
  if (head === undefined) return value;
  const asArray = /^\d+$/.test(head);
  const base: unknown = asArray ? (Array.isArray(root) ? [...root] : []) : isRecord(root) ? { ...root } : {};
  const child = Array.isArray(base) ? base[Number(head)] : (base as Record<string, unknown>)[head];
  const next = insertAt(child ?? null, rest, value);
  if (Array.isArray(base)) {
    while (base.length < Number(head)) base.push(null);
    base[Number(head)] = next;
    return base;
  }
  return { ...(base as Record<string, unknown>), [head]: next };
}

/**
 * Outer aliases the loop reads with `$fromStep` AND rebinds inside its body: only the parts the body reads (the referenced paths, the rest
 * left out), as their data before the loop, wrapped as `{ $literal }` (`LoopNode.bindData`), so replay reads the outer value until the body
 * rebinds the alias. `error` names a value over the size bound.
 */
export function outerDataReadBeforeRebind(
  actions: unknown,
  inner: ReadonlySet<string>,
  data: StepDataBindings,
): { bindData: Record<string, unknown>; error: string | null } {
  const sparse = new Map<string, unknown>();
  for (const ref of fromStepRefs(actions)) {
    if (!inner.has(ref.alias) || !Object.hasOwn(data, ref.alias)) continue;
    const resolved = resolveFromStepRef(ref, data);
    if (resolved.error !== null) return { bindData: {}, error: resolved.error };
    sparse.set(ref.alias, ref.path === '' ? resolved.value : insertAt(sparse.get(ref.alias), ref.path.split('.'), resolved.value));
  }
  return { bindData: Object.fromEntries([...sparse].map(([alias, value]) => [alias, wrapLiteral(value)])), error: null };
}
