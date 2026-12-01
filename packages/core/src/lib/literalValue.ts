/**
 * `{ "$literal": value }` — a value that is data, never an instruction: the plan resolver (`$alias`, `=expr`, `{placeholder}`), the history
 * param resolver and the id remapper walk strings with `mapStringLeaves`, which does not enter this wrapper. `$fromStep` records bound
 * data in this form so replay takes it literally; `unwrapLiterals` removes it right before a command receives its params.
 */

import { isRecord } from './isRecord';

const LITERAL_KEY = '$literal';

export interface LiteralWrapper {
  readonly $literal: unknown;
}

export function isLiteralWrapper(value: unknown): value is LiteralWrapper {
  return isRecord(value) && Object.keys(value).length === 1 && Object.hasOwn(value, LITERAL_KEY);
}

export const wrapLiteral = (value: unknown): LiteralWrapper => ({ $literal: value });

/** Whether replaying `value` unwrapped could read part of it as an instruction (`$alias`, `=expr`) or as a wrapper. */
export function isAmbiguousData(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('$') || value.startsWith('=');
  if (Array.isArray(value)) return value.some(isAmbiguousData);
  if (isLiteralWrapper(value)) return true;
  return isRecord(value) && Object.values(value).some(isAmbiguousData);
}

/** `value` with every wrapper replaced by its content (not unwrapped further); the same reference when it holds none. */
export function unwrapLiterals(value: unknown): unknown {
  if (isLiteralWrapper(value)) return value.$literal;
  if (Array.isArray(value)) {
    const items = value.map(unwrapLiterals);
    return items.every((item, i) => item === value[i]) ? value : items;
  }
  if (!isRecord(value)) return value;
  const entries = Object.entries(value).map(([key, item]) => [key, unwrapLiterals(item)] as const);
  return entries.every(([key, item]) => item === value[key]) ? value : Object.fromEntries(entries);
}
