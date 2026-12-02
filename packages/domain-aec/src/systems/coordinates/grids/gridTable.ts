/**
 * The grid table (FR-S3P-26): rectangular grid axes, elevation planes and radial grids as ONE flat table of mm values, written as CSV or XLSX and read back
 * from either. Columns `table, name, label, x1, y1, x2, y2, value, system`; table is `axis` (name = bubble label, x1 y1 -> x2 y2), `plane` (value = elevation,
 * system = coordinate system name), `radial` (x1 y1 = centre, system), `angle` / `radius` (name = radial grid, value in degrees / mm, label = angle label).
 * @invariant the reader never throws and never evaluates: a cell is text or a finite number; sizes and rows are bounded by the file readers and MAX_GRID_ROWS
 */

import { base64ToUint8Array } from '@lib/base64';
import { readCsv } from '@lib/csvRead';
import { readXlsx, type XlsxReadCell } from '@lib/xlsxRead';
import type { Vec2 } from '@core/model/vectors';

export const GRID_COLUMNS = ['table', 'name', 'label', 'x1', 'y1', 'x2', 'y2', 'value', 'system'] as const;
export const MAX_GRID_ROWS = 100000;

export const GRID_TABLES = ['axis', 'plane', 'radial', 'angle', 'radius'] as const;
export type GridTableKind = (typeof GRID_TABLES)[number];

export interface GridRow {
  /** Row number in the file (header = 1). */
  readonly row: number;
  readonly table: GridTableKind;
  readonly name: string;
  readonly label?: string;
  readonly start?: Vec2;
  readonly end?: Vec2;
  readonly value?: number;
  readonly system?: string;
}

export type GridCell = string | number | null;

export type GridTableRead = { readonly ok: true; readonly rows: readonly GridRow[] } | { readonly ok: false; readonly reason: string };

const GUARDED = /^'[=+\-@\t\r]/;

/** Cell text: NFC, trimmed, the guard quote export_grid puts before a formula-looking text removed. */
const text = (cell: unknown): string => {
  const plain = typeof cell === 'string' ? cell.normalize('NFC').trim() : typeof cell === 'number' ? String(cell) : '';
  return GUARDED.test(plain) ? plain.slice(1) : plain;
};

/** A text a spreadsheet would run as a formula gets a guard quote (read back by the reader). */
export const guardedText = (value: string): string => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

function numberOf(cell: unknown): number | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== 'string' || cell.trim() === '') return undefined;
  const value = Number(cell.trim());
  return Number.isFinite(value) ? value : undefined;
}

const isTable = (value: string): value is GridTableKind => (GRID_TABLES as readonly string[]).includes(value);

/** The rows of a header + data matrix (cells as read from CSV or XLSX), or the reason it is not a grid table. */
export function gridRowsOf(matrix: ReadonlyArray<{ readonly row: number; readonly cells: ReadonlyArray<unknown> }>): GridTableRead {
  const [head, ...body] = matrix;
  if (head === undefined) return { ok: false, reason: 'the file is empty: row 1 must hold the column headers' };
  const columns = head.cells.map((cell) => text(cell).toLowerCase());
  const at = (name: string): number => columns.indexOf(name);
  for (const required of ['table', 'name'])
    if (at(required) < 0) return { ok: false, reason: `row 1 has no "${required}" column (expected ${GRID_COLUMNS.join(', ')})` };
  if (body.length > MAX_GRID_ROWS) return { ok: false, reason: `more than ${MAX_GRID_ROWS} rows` };
  const rows: GridRow[] = [];
  for (const record of body) {
    const cell = (name: string): unknown => (at(name) < 0 ? undefined : record.cells[at(name)]);
    if (record.cells.every((value) => text(value) === '')) continue;
    const table = text(cell('table')).toLowerCase();
    if (!isTable(table)) return { ok: false, reason: `row ${record.row}: unknown table "${table}" (axis, plane, radial, angle, radius)` };
    const name = text(cell('name'));
    if (name === '') return { ok: false, reason: `row ${record.row}: name is empty` };
    const [x1, y1, x2, y2, value] = ['x1', 'y1', 'x2', 'y2', 'value'].map((column) => numberOf(cell(column)));
    const bad = ['x1', 'y1', 'x2', 'y2', 'value'].find((column) => text(cell(column)) !== '' && numberOf(cell(column)) === undefined);
    if (bad !== undefined) return { ok: false, reason: `row ${record.row}: ${bad} is not a finite number` };
    const label = text(cell('label'));
    const system = text(cell('system'));
    rows.push({
      row: record.row,
      table,
      name,
      ...(label === '' ? {} : { label }),
      ...(x1 === undefined || y1 === undefined ? {} : { start: [x1, y1] as Vec2 }),
      ...(x2 === undefined || y2 === undefined ? {} : { end: [x2, y2] as Vec2 }),
      ...(value === undefined ? {} : { value }),
      ...(system === '' ? {} : { system }),
    });
  }
  return { ok: true, rows };
}

/** Reads a grid table from CSV text or from the first worksheet of a base64 XLSX file. */
export function readGridTable(source: { readonly csv?: string | undefined; readonly xlsxBase64?: string | undefined }): GridTableRead {
  if (source.csv !== undefined) {
    const read = readCsv(source.csv);
    if (!read.ok) return { ok: false, reason: `${read.code}: ${read.message} (line ${read.line})` };
    return gridRowsOf(read.rows.map((cells, index) => ({ row: index + 1, cells })));
  }
  const bytes = base64ToUint8Array(source.xlsxBase64 ?? '');
  if (bytes === null) return { ok: false, reason: 'xlsxBase64 is not valid base64' };
  const read = readXlsx(bytes);
  if (!read.ok) return { ok: false, reason: `${read.code}: ${read.message}` };
  const sheet = read.sheets.find((candidate) => !candidate.hidden);
  if (sheet === undefined) return { ok: false, reason: 'the workbook has no visible worksheet' };
  const plain = (cell: XlsxReadCell): unknown => (typeof cell === 'object' && cell !== null ? '' : cell);
  return gridRowsOf(sheet.rows.map(({ row, cells }) => ({ row, cells: cells.map(plain) })));
}
