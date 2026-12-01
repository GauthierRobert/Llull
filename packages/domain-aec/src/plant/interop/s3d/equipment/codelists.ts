/** Codelist resolution of the nozzle sheet (plant 11 S3D, TECHNICAL_SPEC §5.8, S3D-EQP-04 / 05): llull value -> Smart 3D codelist value, defaults flagged. */

import type { CodelistName, MappingRow, S3dModel } from '../model';
import { lookupRow, rowText } from '../view';

export interface CodelistValue {
  /** The Smart 3D value, '' when no row resolves it. */
  readonly value: string;
  /** A row was found. */
  readonly found: boolean;
  /** The value is the codelist's `isDefault` row, not a value llull holds (S3D-EQP-05). */
  readonly defaulted: boolean;
}

const isTrue = (cell: unknown): boolean => cell === true || (typeof cell === 'string' && cell.trim().toLowerCase() === 'true');

/** The Smart 3D value of `llullValue` in `codelist` (an exact row first, then a `*` row); `found` false when the table has no such row. */
export function codelistValue(s3d: S3dModel | null, codelist: CodelistName, llullValue: string): CodelistValue {
  const row = lookupRow(s3d, 'codelist', { codelist, llullValue });
  return row === null ? { value: '', found: false, defaulted: false } : { value: rowText(row, 's3dValue'), found: true, defaulted: false };
}

/** The `isDefault` row of `codelist` (first in table order); `found` false when the codelist has none. */
export function codelistDefault(s3d: S3dModel | null, codelist: CodelistName): CodelistValue {
  const rows: readonly MappingRow[] = s3d?.tables.codelist?.rows ?? [];
  const row = rows.find((candidate) => candidate['codelist'] === codelist && isTrue(candidate['isDefault']));
  return row === undefined
    ? { value: '', found: false, defaulted: false }
    : { value: rowText(row, 's3dValue'), found: true, defaulted: true };
}

/** True when a `size` row of the NPD system lists the nominal size (any Smart 3D spec, or `*`): the equipment NPD equivalence list. */
export function npdListed(s3d: S3dModel | null, npdSystem: 'in' | 'mm', value: number, key: string): boolean {
  const rows: readonly MappingRow[] = s3d?.tables.size?.rows ?? [];
  return rows.some((row) => row['npdSystem'] === npdSystem && (String(row['npd']) === String(value) || String(row['npd']) === key));
}
