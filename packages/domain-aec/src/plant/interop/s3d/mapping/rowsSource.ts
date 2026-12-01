/**
 * Reads the rows of a mapping import (plant 11 S3D, TECHNICAL_SPEC §4): CSV text, an XLSX workbook (through the plant data sheet reader: size and cell
 * limits, formulas never evaluated) or JSON rows. Foreign content is data: nothing in it is executed, and a failure is a coded outcome.
 */

import { sha256Hex } from '@lib/sha256';
import { canonicalJson } from '@lib/canonicalJson';
import { loadSource } from '@aec/plant/data/importTable/sheetSource';
import type { RawCell, RawRow } from './tables';

export interface RowsInput {
  readonly format: 'csv' | 'json' | 'xlsx';
  readonly content?: string | undefined;
  readonly base64?: string | undefined;
  readonly rows?: readonly Readonly<Record<string, string | number | boolean>>[] | undefined;
  readonly sheet?: string | undefined;
}

export type RowsOutcome =
  | { readonly ok: true; readonly rows: readonly RawRow[]; readonly sha256: string; readonly headerRow: number }
  | { readonly ok: false; readonly message: string; readonly paths: readonly string[] };

const bad = (message: string, path: string): RowsOutcome => ({ ok: false, message, paths: [path] });

/** The rows of the import, or why the content cannot be read (`S3D_MAPPING_FORMAT`). */
export function readRows(input: RowsInput): RowsOutcome {
  if (input.format === 'json') {
    if (input.rows === undefined) return bad('format json needs rows (a list of { column: value } objects)', 'rows');
    return {
      ok: true,
      rows: input.rows.map((cells, index) => ({ row: index + 1, cells })),
      sha256: sha256Hex(canonicalJson(input.rows)),
      headerRow: 0,
    };
  }
  const given = input.format === 'csv' ? input.content : input.base64;
  if (given === undefined)
    return bad(
      input.format === 'csv' ? 'format csv needs content (the CSV text)' : 'format xlsx needs base64 (the .xlsx file)',
      input.format === 'csv' ? 'content' : 'base64',
    );
  const source = input.format === 'csv' ? loadSource({ csv: given }) : loadSource({ fileBase64: given, sheet: input.sheet });
  if (!source.ok) return { ok: false, message: source.message, paths: source.paths ?? [] };
  const { table } = source;
  const rows = table.rows
    .map((line): RawRow => {
      const cells: Record<string, RawCell> = {};
      for (const [index, header] of table.header.entries()) if (header !== '') cells[header] = line.cells[index];
      return { row: line.row, cells };
    })
    .filter((line) => Object.values(line.cells).some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== ''));
  return { ok: true, rows, sha256: table.sha256, headerRow: 1 };
}
