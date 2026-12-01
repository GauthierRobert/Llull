/** Deep merge, change paths and hashes of the S3D profile and tables (plant 11 S3D, TECHNICAL_SPEC §3.1, §5.2). Pure, never mutates its arguments. */

import { canonicalJson } from '@lib/canonicalJson';
import { isRecord } from '@lib/isRecord';
import { sha256Hex } from '@lib/sha256';
import type { S3dModel } from './model';

/** `patch` laid over `base`: objects merge key by key, every other value (arrays included) replaces; `undefined` in the patch keeps the base value. */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (!isRecord(base) || !isRecord(patch)) return patch;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) merged[key] = key in base ? deepMerge(base[key], value) : value;
  return merged;
}

/** Leaf paths (`ifc.schema`, `severity.S3D-STL-03`) whose value differs between two profiles, sorted. */
export function changedPaths(before: unknown, after: unknown, prefix = ''): string[] {
  if (isRecord(before) || isRecord(after)) {
    const left = isRecord(before) ? before : {};
    const right = isRecord(after) ? after : {};
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    return keys.flatMap((key) => changedPaths(left[key], right[key], prefix === '' ? key : `${prefix}.${key}`));
  }
  return canonicalJson(before) === canonicalJson(after) ? [] : [prefix];
}

export const profileHash = (profile: unknown): string => `sha256:${sha256Hex(canonicalJson(profile))}`;

/** Hash of the mapping tables (kind, source hash, row count, unverified flag, rows): changes whenever a table is imported. */
export const tablesHash = (s3d: S3dModel | null): string => `sha256:${sha256Hex(canonicalJson(s3d?.tables ?? {}))}`;
