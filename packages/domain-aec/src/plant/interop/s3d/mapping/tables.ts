/**
 * Row normalisation of the S3D mapping tables (plant 11 S3D, TECHNICAL_SPEC §3.2): column checks, value typing, duplicate keys and the stored order
 * (rows sorted by their key columns). Pure; never throws on foreign input: a bad row is a rejection with a stable code.
 */

import { appendAll } from '@lib/appendAll';
import { CODELISTS, EQUIPMENT_CLASS_MODES, TABLE_COLUMNS, type MappingRow, type MappingTableKind, type MappingValue } from '../model';

export type RawCell = string | number | boolean | null | undefined | object;
export interface RawRow {
  /** Row number in the source (CSV / XLSX: the 1-based line, the header is 1; JSON: the 1-based index). */
  readonly row: number;
  readonly cells: Readonly<Record<string, RawCell>>;
}

export interface MappingRejection {
  /** 1-based source row; 1 for a header column of a CSV / XLSX source, 0 for a column of a JSON source as a whole. */
  readonly row: number;
  readonly code: 'S3D_MAPPING_COLUMN' | 'S3D_MAPPING_DUPLICATE';
  readonly column: string;
  readonly message: string;
}

const NUMERIC_COLUMNS: ReadonlySet<string> = new Set(['npd']);
const BOOLEAN_COLUMNS: ReadonlySet<string> = new Set(['isDefault']);

const isScalar = (cell: RawCell): cell is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof cell);

/** Key of a row, `|`-joined key column values (used for duplicates and in messages). */
export const rowKey = (kind: MappingTableKind, row: Readonly<Record<string, unknown>>): string =>
  TABLE_COLUMNS[kind].keys.map((column) => String(row[column])).join('|');

function typed(column: string, cell: RawCell): MappingValue | null {
  if (!isScalar(cell)) return null;
  if (NUMERIC_COLUMNS.has(column)) {
    const value = typeof cell === 'number' ? cell : typeof cell === 'string' && cell.trim() !== '' ? Number(cell.trim()) : Number.NaN;
    return Number.isFinite(value) ? value : null;
  }
  if (BOOLEAN_COLUMNS.has(column)) {
    if (typeof cell === 'boolean') return cell;
    const word = String(cell).trim().toLowerCase();
    return ['true', '1', 'yes'].includes(word) ? true : ['false', '0', 'no', ''].includes(word) ? false : null;
  }
  return String(cell).trim();
}

/** Why a typed value is not allowed in its column, or null. */
function valueProblem(kind: MappingTableKind, column: string, value: MappingValue): string | null {
  if (kind === 'codelist' && column === 'codelist' && !(CODELISTS as readonly string[]).includes(String(value)))
    return `unknown codelist "${String(value)}" (use ${CODELISTS.join(', ')})`;
  if (kind === 'equipment_class' && column === 'mode' && !(EQUIPMENT_CLASS_MODES as readonly string[]).includes(String(value)))
    return `unknown mode "${String(value)}" (use ${EQUIPMENT_CLASS_MODES.join(', ')})`;
  if (kind === 'size' && column === 'npdSystem' && !['in', 'mm'].includes(String(value)))
    return `npdSystem must be in or mm, not "${String(value)}"`;
  if (kind === 'size' && column === 'npd' && Number(value) <= 0) return 'npd must be > 0';
  return null;
}

const reject = (row: number, column: string, message: string, code: MappingRejection['code'] = 'S3D_MAPPING_COLUMN'): MappingRejection => ({
  row,
  code,
  column,
  message,
});

function compareValues(a: MappingValue | undefined, b: MappingValue | undefined): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Rows sorted by the key columns of `kind` (stable, deterministic: AF-13). */
export const sortRows = (kind: MappingTableKind, rows: readonly MappingRow[]): MappingRow[] =>
  [...rows].sort((a, b) => {
    for (const column of TABLE_COLUMNS[kind].keys) {
      const delta = compareValues(a[column], b[column]);
      if (delta !== 0) return delta;
    }
    return 0;
  });

export interface NormalisedRows {
  readonly accepted: readonly MappingRow[];
  readonly rejected: readonly MappingRejection[];
}

/** Types and checks `rows` against the columns of `kind`: unknown columns are rejected once (and dropped), a bad row is rejected, a repeated key keeps its first row. */
export function normaliseRows(kind: MappingTableKind, rows: readonly RawRow[], headerRow: number): NormalisedRows {
  const spec = TABLE_COLUMNS[kind];
  const known = new Set([...spec.keys, ...spec.required, ...spec.optional]);
  const rejected: MappingRejection[] = [];
  const unknown = new Set(rows.flatMap((raw) => Object.keys(raw.cells)).filter((column) => !known.has(column) && column !== ''));
  for (const column of [...unknown].sort())
    rejected.push(reject(headerRow, column, `unknown column "${column}" (columns of ${kind}: ${[...known].join(', ')})`));
  const accepted: MappingRow[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    const row: Record<string, MappingValue> = {};
    const problems: MappingRejection[] = [];
    for (const column of known) {
      const cell = raw.cells[column];
      const required = spec.keys.includes(column) || spec.required.includes(column);
      const empty = cell === undefined || cell === null || (typeof cell === 'string' && cell.trim() === '');
      if (empty) {
        if (required) problems.push(reject(raw.row, column, `${kind} row needs a value in column "${column}"`));
        continue;
      }
      const value = typed(column, cell);
      const problem =
        value === null
          ? `column "${column}" must be ${NUMERIC_COLUMNS.has(column) ? 'a number' : BOOLEAN_COLUMNS.has(column) ? 'true or false' : 'a text'}`
          : valueProblem(kind, column, value);
      if (value === null || problem !== null) problems.push(reject(raw.row, column, problem ?? ''));
      else row[column] = value;
    }
    if (problems.length > 0) {
      appendAll(rejected, problems);
      continue;
    }
    const key = rowKey(kind, row);
    if (seen.has(key))
      rejected.push(reject(raw.row, spec.keys.join('+'), `${kind} key ${key} repeats an earlier row`, 'S3D_MAPPING_DUPLICATE'));
    else {
      seen.add(key);
      accepted.push(row);
    }
  }
  return { accepted, rejected };
}
