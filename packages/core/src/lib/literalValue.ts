/**
 * `{ "$literal": value }` — a value that is data, never an instruction: the plan resolver (`$alias`, `=expr`, `{placeholder}`), the history
 * param resolver and the id remapper walk strings with `mapStringLeaves`, which does not enter this wrapper. `$fromStep` records every bound
 * value in this form (and a plan may write one itself as an escape) so replay takes it literally; `unwrapLiterals` removes it right before a command receives its params.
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

/** Whether `value` holds a wrapper anywhere (a step recording one is flagged `FeatureStep.literalParams`). */
export function hasLiteralWrapper(value: unknown): boolean {
  if (isLiteralWrapper(value)) return true;
  if (Array.isArray(value)) return value.some(hasLiteralWrapper);
  return isRecord(value) && Object.values(value).some(hasLiteralWrapper);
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
