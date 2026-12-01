/**
 * `{ "$fromStep": "<alias>", "path": "a.b.0" }` plan binding (TR-SCN-03): a param value that resolves, when the target step runs, to a deep copy
 * of the `data` an EARLIER step with `as: "<alias>"` returned. Substituted before the target command's zod validation.
 */

import { isRecord } from '../../lib/isRecord';

/** Longest `path` text and most segments the binding accepts. */
export const MAX_FROM_STEP_PATH_CHARS = 200;
export const MAX_FROM_STEP_PATH_SEGMENTS = 16;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export interface FromStepRef {
  alias: string;
  path: string;
}

/** `data` of the earlier steps, by their `as` alias (no prototype). */
export type StepDataBindings = Record<string, unknown>;

export const newStepDataBindings = (): StepDataBindings => Object.create(null) as StepDataBindings;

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
  const segments = path.split('.');
  let node: unknown = data;
  for (const segment of segments) {
    if (Array.isArray(node)) node = /^\d+$/.test(segment) ? node[Number(segment)] : undefined;
    else node = isRecord(node) && Object.hasOwn(node, segment) ? node[segment] : undefined;
    if (node === undefined) return { value: undefined, error: `nothing at "${segment}"` };
  }
  return { value: node, error: null };
}

/** Deep copy of plain JSON-like data (the result never aliases an earlier step's data). */
function copyData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyData);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyData(item)]));
  return value;
}

export function resolveFromStepRef(ref: FromStepRef, data: StepDataBindings): { value: unknown; error: string | null } {
  const where = `$fromStep "${ref.alias}" path "${ref.path}"`;
  if (!(ref.alias in data)) return { value: undefined, error: `${where}: no earlier step with alias "${ref.alias}" returned data` };
  const read = readPath(data[ref.alias], ref.path);
  return read.error === null ? { value: copyData(read.value), error: null } : { value: undefined, error: `${where}: ${read.error}` };
}

/** Replaces every `$fromStep` reference inside `value` (nested objects / arrays walked); the first failure is returned as `error`. */
export function substituteFromStep(value: unknown, data: StepDataBindings): { value: unknown; error: string | null } {
  const ref = asFromStepRef(value);
  if (ref) return resolveFromStepRef(ref, data);
  if (!Array.isArray(value) && !isRecord(value)) return { value, error: null };
  let error: string | null = null;
  const visit = (item: unknown): unknown => {
    if (error !== null) return item;
    const inner = substituteFromStep(item, data);
    error = inner.error;
    return inner.value;
  };
  const out = Array.isArray(value) ? value.map(visit) : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
  return error === null ? { value: out, error: null } : { value: undefined, error };
}

/** Every `$fromStep` reference inside `value` (validate mode). */
export function fromStepRefs(value: unknown, into: FromStepRef[] = []): FromStepRef[] {
  const ref = asFromStepRef(value);
  if (ref) into.push(ref);
  else if (Array.isArray(value)) for (const item of value) fromStepRefs(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) fromStepRefs(item, into);
  return into;
}

/** `value` with every reference to an alias bound outside (not in `inner`) replaced by the data it resolves to; others (re-resolved on replay) stay. */
export function freezeFromStep(value: unknown, inner: ReadonlySet<string>, data: StepDataBindings): unknown {
  const ref = asFromStepRef(value);
  if (ref) {
    const resolved = inner.has(ref.alias) ? null : resolveFromStepRef(ref, data);
    return resolved?.error === null ? resolved.value : value;
  }
  if (Array.isArray(value)) return value.map((item) => freezeFromStep(item, inner, data));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, freezeFromStep(item, inner, data)]));
  return value;
}
