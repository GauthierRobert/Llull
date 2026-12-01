/** Minimal CSV reader for cable lists: quoted cells, `""` escapes, comma / semicolon / tab separator taken from the header line. Cells are text, never evaluated. */

import { isRecord } from '@lib/isRecord';

const LIMIT_ROWS = 20000;

function splitLine(line: string, separator: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i] as string;
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === separator) {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  cells.push(cell);
  return cells.map((value) => value.trim());
}

const NUMERIC = new Set(['odMm', 'bendFactor', 'kgPerM']);
const POINTS: Readonly<Record<string, string>> = { fromPoint: 'from', toPoint: 'to' };

/** Rows of a cable-list CSV as records ready for `cableDraftOf`, or the reason it cannot be read. */
export function parseCableCsv(
  text: string,
): { readonly ok: true; readonly rows: Array<Record<string, unknown>> } | { readonly ok: false; readonly reason: string } {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return { ok: false, reason: 'the CSV needs a header line and at least one row' };
  if (lines.length - 1 > LIMIT_ROWS) return { ok: false, reason: `more than ${LIMIT_ROWS} rows` };
  const header = lines[0] as string;
  const separator = [',', ';', '\t'].reduce(
    (best, candidate) => (header.split(candidate).length > header.split(best).length ? candidate : best),
    ',',
  );
  const columns = splitLine(header, separator);
  const rows: Array<Record<string, unknown>> = [];
  for (let n = 1; n < lines.length; n++) {
    const cells = splitLine(lines[n] as string, separator);
    if (cells.length !== columns.length)
      return { ok: false, reason: `row ${n} has ${cells.length} cells, the header has ${columns.length}` };
    const row: Record<string, unknown> = {};
    columns.forEach((name, index) => {
      const cell = cells[index] as string;
      if (cell === '') return;
      const point = Object.hasOwn(POINTS, name) ? POINTS[name] : undefined;
      if (point !== undefined) {
        const parts = cell.split(/\s+/).map(Number);
        const base = isRecord(row[point]) ? row[point] : typeof row[point] === 'string' ? { equipment: row[point] } : {};
        row[point] = { ...base, point: parts };
      } else if (NUMERIC.has(name)) row[name] = Number(cell);
      else if ((name === 'from' || name === 'to') && isRecord(row[name])) row[name] = { ...row[name], equipment: cell };
      else row[name] = cell;
    });
    rows.push(row);
  }
  return { ok: true, rows };
}
