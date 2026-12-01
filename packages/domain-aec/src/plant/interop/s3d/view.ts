/**
 * The S3D profile view (plant 11 S3D, TECHNICAL_SPEC §2): the only module of the S3D plugin that the building (export_ifc) and fabrication
 * (export_pcf) plugins import. It imports nothing from them (no cycle).
 */

import type { CadDocument } from '@core/model/types';
import type { S3dFinding, S3dLayer, S3dRuleView } from './rules/types';
import { getS3d, TABLE_COLUMNS, type MappingRow, type MappingTableKind, type S3dModel } from './model';

/** The stored S3D slice, or null when no profile was set. */
export const s3dProfileView = (doc: CadDocument): S3dModel | null => getS3d(doc);

/** Wildcard of a key column: a row with `*` matches any value of that column (exact rows win). */
export const WILDCARD = '*';

const same = (cell: unknown, value: string | number): boolean =>
  cell === value || (typeof cell === 'number' && String(cell) === String(value)) || (typeof cell === 'string' && cell === String(value));

/**
 * The row of `table` whose key columns match `key` (exact before wildcard, the most specific wildcard row first); null when the table or the
 * row is missing (a finding, never a guess: FR-S3D-04).
 */
export function lookupRow(
  s3d: S3dModel | null,
  table: MappingTableKind,
  key: Readonly<Record<string, string | number>>,
): MappingRow | null {
  const rows = s3d?.tables[table]?.rows;
  if (rows === undefined) return null;
  const columns = TABLE_COLUMNS[table].keys;
  let best: MappingRow | null = null;
  let bestWildcards = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    let wildcards = 0;
    let match = true;
    for (const column of columns) {
      const wanted = key[column];
      const cell = row[column];
      if (wanted !== undefined && same(cell, wanted)) continue;
      if (cell === WILDCARD) wildcards += 1;
      else {
        match = false;
        break;
      }
    }
    if (match && wildcards < bestWildcards) {
      best = row;
      bestWildcards = wildcards;
    }
  }
  return best;
}

/** A string value column of a row, '' when absent. */
export const rowText = (row: MappingRow | null, column: string): string => {
  const value = row?.[column];
  return value === undefined ? '' : String(value);
};

/**
 * Port to the S3D rule engine for the exporters of other plugins (`export_ifc`, `export_pcf` with `profile: "s3d"`): the `s3d-interop` plugin
 * installs the checker on install, so those plugins run the S3D rules without importing the rule modules (no cycle, L10).
 */
export type S3dChecker = (view: S3dRuleView, layers?: readonly S3dLayer[]) => S3dFinding[];

let installedChecker: S3dChecker | null = null;

/** Installs the checker (`null` uninstalls it: the exporters then refuse). */
export const installS3dChecker = (checker: S3dChecker | null): void => {
  installedChecker = checker;
};

/** True when the `s3d-interop` plugin installed its rules; the profile exporters refuse (S3D_PARAM_INVALID) without it instead of passing unchecked. */
export const s3dCheckerInstalled = (): boolean => installedChecker !== null;

/** Findings of the installed S3D rules over `view` (empty when none is installed: check `s3dCheckerInstalled` first). */
export const runS3dChecks: S3dChecker = (view, layers) => (installedChecker === null ? [] : installedChecker(view, layers));

/** S3D-GEN-14 findings for an export forced past `forcedRules` (the meta layer re-run with them); empty when nothing was forced. */
export const forcedFindings = (view: S3dRuleView, forcedRules: NonNullable<S3dRuleView['forcedRules']>): S3dFinding[] =>
  forcedRules.length === 0 ? [] : runS3dChecks({ ...view, forcedRules }, ['meta']).filter((finding) => finding.ruleId === 'S3D-GEN-14');
