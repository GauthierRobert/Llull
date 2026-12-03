/** `import_grid` (FR-S3P-26): the grid table of export_grid (CSV or XLSX) back into the document: rectangular axes, elevation planes, radial grids. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { addGrids, gridLabels } from '../../../building/elements/grid';
import { getBuilding } from '../../../building/model';
import { commitBuilding } from '../../../building/evaluate/evaluateElements';
import { refuseCoordinates } from '../codes';
import {
  MAX_RADIAL_LINES,
  findNamed,
  getCoordinates,
  withCoordinates,
  type CoordinatesSlice,
  type ElevationPlane,
  type RadialGrid,
} from '../model';
import { readGridTable, type GridRow } from '../grids/gridTable';

const MAX_AXES = 10000;

interface Failure {
  readonly code: string;
  readonly message: string;
}

interface Pending {
  readonly axes: Array<{ label: string; start: Vec2; end: Vec2 }>;
  readonly planes: ElevationPlane[];
  readonly grids: RadialGrid[];
}

const distinct = (values: readonly (number | string)[]): boolean => new Set(values).size === values.length;

function systemId(slice: CoordinatesSlice, row: GridRow): string | undefined | Failure {
  if (row.system === undefined) return undefined;
  const system = findNamed(slice.systems, slice.systemOrder, row.system);
  return system === undefined ? { code: 'CRD_SYSTEM_UNKNOWN', message: `row ${row.row}: no coordinate system "${row.system}"` } : system.id;
}

/** The radial grid of one `radial` row and the angle / radius rows that name it. */
interface LineRows {
  readonly angles: GridRow[];
  readonly radii: GridRow[];
}

function radialOf(slice: CoordinatesSlice, row: GridRow, lines: LineRows | undefined): RadialGrid | Failure {
  const fail = (message: string): Failure => ({
    code: 'CRD_GRID_IMPORT_INVALID',
    message: `row ${row.row}: radial grid ${row.name}: ${message}`,
  });
  if (row.start === undefined) return fail('x1 and y1 (the centre) are required');
  const system = systemId(slice, row);
  if (typeof system === 'object') return system;
  const angles = lines?.angles ?? [];
  const radii = lines?.radii ?? [];
  if (angles.length === 0 || radii.length === 0) return fail('give at least one angle row and one radius row');
  if (angles.length > MAX_RADIAL_LINES || radii.length > MAX_RADIAL_LINES) return fail(`at most ${MAX_RADIAL_LINES} angles / radii`);
  if (angles.some((angle) => angle.value === undefined) || radii.some((radius) => radius.value === undefined))
    return fail('every angle and radius row needs a value');
  const anglesDeg = angles.map((angle) => angle.value as number);
  const radiiMm = radii.map((radius) => radius.value as number);
  if (radiiMm.some((radius) => radius <= 0)) return fail('radii must be > 0');
  if (!distinct(anglesDeg.map((angle) => Math.round((((angle % 360) + 360) % 360) * 1e9) / 1e9)) || !distinct(radiiMm))
    return fail('angles (modulo 360) and radii must be distinct');
  const labelled = angles.filter((angle) => angle.label !== undefined);
  if (labelled.length !== 0 && (labelled.length !== angles.length || !distinct(labelled.map((angle) => angle.label as string))))
    return fail('labels must be given for every angle and be distinct');
  return {
    id: nextId('rgrid'),
    name: row.name,
    centre: row.start,
    anglesDeg,
    radiiMm,
    ...(labelled.length === 0 ? {} : { labels: labelled.map((angle) => angle.label as string) }),
    ...(system === undefined ? {} : { system }),
  };
}

/** Key of an axis by its two end points, either direction (exact coordinates, as the duplicate test of add_grid_line). */
const segmentKey = (a: Vec2, b: Vec2): string => {
  const [p, q] = [`${a[0]},${a[1]}`, `${b[0]},${b[1]}`];
  return p <= q ? `${p}|${q}` : `${q}|${p}`;
};

function pendingOf(doc: CadDocument, rows: readonly GridRow[]): Pending | Failure {
  const slice = getCoordinates(doc);
  const building = getBuilding(doc);
  const labels = new Set(gridLabels(building));
  const segments = new Set<string>();
  for (const element of Object.values(building.elements))
    if (element.category === 'grid') segments.add(segmentKey(element.start, element.end));
  const axisRows = rows.reduce((count, row) => count + (row.table === 'axis' ? 1 : 0), 0);
  if (axisRows > MAX_AXES) return { code: 'CRD_GRID_IMPORT_INVALID', message: `more than ${MAX_AXES} axes` };
  const lineRows = new Map<string, LineRows>();
  for (const row of rows) {
    if (row.table !== 'angle' && row.table !== 'radius') continue;
    const group = lineRows.get(row.name) ?? { angles: [], radii: [] };
    (row.table === 'angle' ? group.angles : group.radii).push(row);
    lineRows.set(row.name, group);
  }
  const pending: Pending = { axes: [], planes: [], grids: [] };
  const planeNames = new Set(Object.values(slice.planes).map((plane) => plane.name));
  const gridNames = new Set(Object.values(slice.grids).map((grid) => grid.name));
  const radialNames = new Set(rows.filter((row) => row.table === 'radial').map((row) => row.name));
  for (const row of rows) {
    const fail = (code: string, message: string): Failure => ({ code, message: `row ${row.row}: ${message}` });
    if (row.table === 'axis') {
      if (row.start === undefined || row.end === undefined) return fail('CRD_GRID_IMPORT_INVALID', 'an axis needs x1, y1, x2, y2');
      if (row.start[0] === row.end[0] && row.start[1] === row.end[1])
        return fail('CRD_GRID_IMPORT_INVALID', `axis ${row.name} has zero length`);
      if (labels.has(row.name)) return fail('CRD_NAME_DUPLICATE', `a grid axis ${row.name} exists`);
      const [start, end] = [row.start, row.end];
      const key = segmentKey(start, end);
      if (segments.has(key)) return fail('CRD_NAME_DUPLICATE', `an axis already runs between the points of ${row.name}`);
      segments.add(key);
      labels.add(row.name);
      pending.axes.push({ label: row.name, start, end });
    } else if (row.table === 'plane') {
      if (row.value === undefined) return fail('CRD_GRID_IMPORT_INVALID', `plane ${row.name} needs a value (elevation, mm)`);
      if (planeNames.has(row.name)) return fail('CRD_NAME_DUPLICATE', `an elevation plane "${row.name}" exists`);
      const system = systemId(slice, row);
      if (typeof system === 'object') return system;
      planeNames.add(row.name);
      pending.planes.push({ id: nextId('plane'), name: row.name, elevationMm: row.value, ...(system === undefined ? {} : { system }) });
    } else if (row.table === 'radial') {
      if (gridNames.has(row.name)) return fail('CRD_NAME_DUPLICATE', `a radial grid "${row.name}" exists`);
      const grid = radialOf(slice, row, lineRows.get(row.name));
      if ('code' in grid) return grid;
      gridNames.add(row.name);
      pending.grids.push(grid);
    } else if (!radialNames.has(row.name))
      return fail('CRD_GRID_IMPORT_INVALID', `${row.table} row for "${row.name}", which has no radial row`);
  }
  return pending;
}

/**
 * @affects building grid elements (axes), systems.coordinates.planes[new ids], systems.coordinates.grids[new ids]
 * @invariant atomic: one bad row refuses the whole file and names the row; values are mm (the document is mm); existing axes, planes and radial grids are never replaced (a name that exists is refused); references to coordinate systems are by name or id and must resolve now
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; neither / both of csv and xlsxBase64, unreadable file, bad cell, unknown table, axis without points, radial grid without centre / angle / radius rows -> CRD_GRID_IMPORT_INVALID; unknown system -> CRD_SYSTEM_UNKNOWN; existing label / name or duplicate axis -> CRD_NAME_DUPLICATE
 */
export const importGrid = defineCommand({
  name: 'import_grid',
  description:
    'Import the grid table written by export_grid (CSV text or a base64 XLSX workbook): rectangular grid axes (table axis: label, x1 y1 -> x2 y2), elevation planes (plane: name, value = elevation mm, system), ' +
    'radial grids (radial: name, x1 y1 = centre, system; then angle rows: value degrees, label; radius rows: value mm). Columns table, name, label, x1, y1, x2, y2, value, system (mm). ' +
    'All rows or none: a bad row refuses the file and is named; existing labels / names are refused, never replaced. system is a coordinate system name or id that must exist. Mm documents only. ' +
    'With the CLI, file=<path> fills csv. Returns data { axes, planes, radialGrids }.',
  params: z.object({
    csv: z.string().max(20_000_000).describe('The table as CSV text (give csv or xlsxBase64, not both).').optional(),
    xlsxBase64: z
      .string()
      .max(48_000_000)
      .describe('The table as a base64 XLSX workbook, first visible worksheet (give csv or xlsxBase64, not both).')
      .optional(),
  }),
  run: (doc, { csv, xlsxBase64 }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'import_grid', code, message, [], paths);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    if ((csv === undefined) === (xlsxBase64 === undefined))
      return fail('CRD_GRID_IMPORT_INVALID', 'give exactly one of csv and xlsxBase64', ['csv', 'xlsxBase64']);
    const table = readGridTable({ csv, xlsxBase64 });
    if (!table.ok) return fail('CRD_GRID_IMPORT_INVALID', table.reason, [csv === undefined ? 'xlsxBase64' : 'csv']);
    if (table.rows.length === 0) return fail('CRD_GRID_IMPORT_INVALID', 'the table has no rows');
    const pending = pendingOf(doc, table.rows);
    if ('code' in pending) return fail(pending.code, pending.message);
    const slice = getCoordinates(doc);
    const withRecords = withCoordinates(doc, {
      ...slice,
      planes: { ...slice.planes, ...Object.fromEntries(pending.planes.map((plane) => [plane.id, plane])) },
      planeOrder: [...slice.planeOrder, ...pending.planes.map((plane) => plane.id)],
      grids: { ...slice.grids, ...Object.fromEntries(pending.grids.map((grid) => [grid.id, grid])) },
      gridOrder: [...slice.gridOrder, ...pending.grids.map((grid) => grid.id)],
    });
    const records = [...pending.planes.map((plane) => plane.id), ...pending.grids.map((grid) => grid.id)];
    const counts = { axes: pending.axes.length, planes: pending.planes.length, radialGrids: pending.grids.length };
    const summary = `Imported ${counts.axes} grid axis/axes, ${counts.planes} elevation plane(s), ${counts.radialGrids} radial grid(s).`;
    if (pending.axes.length === 0) return { document: withRecords, summary, affected: records, data: counts };
    const building = addGrids(getBuilding(withRecords), pending.axes);
    const axisIds = building.elementOrder.slice(-pending.axes.length);
    const result = commitBuilding(withRecords, building, axisIds, summary, counts);
    return { ...result, affected: [...result.affected, ...records] };
  },
});
