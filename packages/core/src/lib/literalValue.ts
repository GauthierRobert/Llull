/**
 * `{ "$literal": value }` — a value that is data, never an instruction: the plan resolver (`$alias`, `=expr`, `{placeholder}`) walks strings
 * with `mapStringLeaves`, which does not enter this wrapper. A plan step wraps every `$fromStep` bound value (a plan may also write one itself
 * as an escape); `unwrapLiterals` removes it right before a command receives its params. A top-level `FeatureStep.params` never keeps a wrapper:
 * `literalPathsOf` lists where they were (`FeatureStep.literalPaths`) and the history resolvers skip those paths; `wrapAtPaths` puts them back
 * when a step becomes a plan action (`squash_steps`).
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

/** The path of a child of `path`: `a.b` for an object key, `a[0]` for an array index (the format `mapStringLeaves` reports). */
export const childPath = (path: string, key: string | number): string =>
  typeof key === 'number' ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`;

/** Paths (see `childPath`) of the outermost wrappers in `value`; the wrappers themselves are not entered. */
export function literalPathsOf(value: unknown, path = '', into: string[] = []): string[] {
  if (isLiteralWrapper(value)) into.push(path);
  else if (Array.isArray(value)) value.forEach((item, i) => literalPathsOf(item, childPath(path, i), into));
  else if (isRecord(value)) for (const [key, item] of Object.entries(value)) literalPathsOf(item, childPath(path, key), into);
  return into;
}

/** `value` with a wrapper put around the content at every path in `paths` and around every wrapper-shaped object elsewhere (that is data). */
export function wrapAtPaths(value: unknown, paths: ReadonlySet<string>, path = ''): unknown {
  if (paths.has(path) || isLiteralWrapper(value)) return wrapLiteral(value);
  if (Array.isArray(value)) return value.map((item, i) => wrapAtPaths(item, paths, childPath(path, i)));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wrapAtPaths(item, paths, childPath(path, key))] as const));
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
