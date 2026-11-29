/** Text formats of the measurement report: csv (RFC 4180), json, markdown. Cells that a spreadsheet could read as a formula are neutralised. */

import type { MeasurementRef } from '../../model/measurements';
import type { MeasurementRow } from './measurementRows';

export const REPORT_FORMATS = ['csv', 'json', 'markdown'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

const COLUMNS = ['name', 'id', 'kind', 'value', 'unit', 'refs', 'status'] as const;

const refText = (ref: MeasurementRef, precision: number): string =>
  'entityId' in ref ? ref.entityId : `(${ref.point.map((n) => n.toFixed(precision)).join(' ')})`;

function cells(row: MeasurementRow, precision: number): string[] {
  const value =
    row.value === null
      ? ''
      : row.vector === undefined
        ? row.value.toFixed(precision)
        : `(${row.vector.map((n) => n.toFixed(precision)).join(' ')})`;
  return [row.name, row.id, row.kind, value, row.unit, row.refs.map((ref) => refText(ref, precision)).join('; '), row.status];
}

const safeCell = (text: string): string => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
const csvCell = (text: string): string => (/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const markdownCell = (text: string): string =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/[\r\n]+/g, ' ');

/** The report as text in `format` (units are the document's; values at `precision` decimals, json at full precision). */
export function formatReport(format: ReportFormat, rows: readonly MeasurementRow[], precision: number): string {
  if (format === 'json')
    return JSON.stringify(
      rows.map((row) => ({ ...row, display: undefined })),
      null,
      2,
    );
  const table = rows.map((row) => cells(row, precision));
  if (format === 'csv')
    return (
      [COLUMNS as readonly string[], ...table.map((line) => line.map(safeCell))].map((line) => line.map(csvCell).join(',')).join('\r\n') +
      '\r\n'
    );
  const header = `| ${COLUMNS.join(' | ')} |\n| ${COLUMNS.map(() => '---').join(' | ')} |`;
  return [header, ...table.map((line) => `| ${line.map(markdownCell).join(' | ')} |`)].join('\n') + '\n';
}
