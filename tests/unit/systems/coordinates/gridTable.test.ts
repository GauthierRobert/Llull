/** export_grid / import_grid: the grid table round trip as CSV and XLSX, atomic refusals, formula guard (FR-S3P-26, S3P-CRD-05). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { getBuilding } from '@aec/building/model';
import { readGridTable } from '@aec/systems/coordinates/grids/gridTable';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';

interface Exported {
  format: string;
  files: Array<{ fileName: string; content?: string; base64?: string }>;
  counts: { axes: number; planes: number; radialGrids: number };
  rows: number;
}

function scene(): CadDocument {
  let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'UNIT-1', origin: [1000, 2000, 50], rotationDegCcw: 30 });
  doc = apply(doc, 'add_grid_system', { xSpacings: [6000, 6000], ySpacings: [5000] });
  doc = apply(doc, 'add_elevation_plane', { name: 'TOS-PIPERACK', elevationMm: 6500 });
  doc = apply(doc, 'add_elevation_plane', { name: 'HPP', elevationMm: 300, system: 'UNIT-1' });
  return apply(doc, 'add_radial_grid', {
    name: 'TANKS',
    centre: [100, 200],
    anglesDeg: [0, 90, 225],
    radiiMm: [5000, 9000],
    labels: ['A', 'B', 'C'],
    system: 'UNIT-1',
  });
}

const target = (): CadDocument =>
  apply(createEmptyDocument(), 'define_coordinate_system', { name: 'UNIT-1', origin: [1000, 2000, 50], rotationDegCcw: 30 });
const tableOf = (doc: CadDocument, format: 'csv' | 'xlsx'): Exported => data<Exported>(doc, 'export_grid', { format });
const axesOf = (doc: CadDocument): string[] =>
  Object.values(getBuilding(doc).elements).flatMap((element) =>
    element.category === 'grid' ? [`${element.mark}:${element.start}>${element.end}`] : [],
  );

describe('export_grid / import_grid', () => {
  it('exports axes, planes and radial grids and reads the CSV back into an equal table', () => {
    const doc = scene();
    const csv = tableOf(doc, 'csv');
    expect(csv.counts).toEqual({ axes: 5, planes: 2, radialGrids: 1 });
    expect(csv.rows).toBe(5 + 2 + 1 + 3 + 2);
    const imported = execute(target(), 'import_grid', { csv: csv.files[0]?.content });
    expect(imported.data).toEqual(csv.counts);
    expect(imported.summary).toContain('5 grid axis/axes');
    expect(axesOf(imported.document).sort()).toEqual(axesOf(doc).sort());
    expect(tableOf(imported.document, 'csv').files[0]?.content).toBe(csv.files[0]?.content);
    expect(getCoordinates(imported.document).planeOrder).toHaveLength(2);
    expect(imported.affected.length).toBeGreaterThan(5);
  });

  it('round-trips XLSX the same way and is deterministic', () => {
    const doc = scene();
    const xlsx = tableOf(doc, 'xlsx');
    expect(xlsx.files[0]?.fileName).toBe('grids.xlsx');
    expect(tableOf(doc, 'xlsx').files[0]?.base64).toBe(xlsx.files[0]?.base64);
    const imported = apply(target(), 'import_grid', { xlsxBase64: xlsx.files[0]?.base64 });
    expect(tableOf(imported, 'csv').files[0]?.content).toBe(tableOf(doc, 'csv').files[0]?.content);
  });

  it('exports and imports pure: the input documents do not change', () => {
    const doc = scene();
    const csv = tableOf(doc, 'csv').files[0]?.content;
    const before = JSON.stringify(doc);
    execute(doc, 'export_grid', {});
    expect(JSON.stringify(doc)).toBe(before);
    const empty = target();
    const emptyBefore = JSON.stringify(empty);
    execute(empty, 'import_grid', { csv });
    expect(JSON.stringify(empty)).toBe(emptyBefore);
  });

  it('guards formula-looking names on export and restores them on import', () => {
    let doc = apply(createEmptyDocument(), 'add_elevation_plane', { name: '=SUM(A1)', elevationMm: 1 });
    doc = apply(doc, 'add_elevation_plane', { name: 'neg', elevationMm: -5 });
    const csv = tableOf(doc, 'csv').files[0]?.content as string;
    expect(csv).toContain("'=SUM(A1)");
    const back = apply(createEmptyDocument(), 'import_grid', { csv });
    expect(Object.values(getCoordinates(back).planes).map((plane) => [plane.name, plane.elevationMm])).toEqual([
      ['=SUM(A1)', 1],
      ['neg', -5],
    ]);
  });

  it('refuses a bad file atomically and names the row', () => {
    const head = 'table,name,label,x1,y1,x2,y2,value,system\n';
    const refuse = (body: string, code: string, text?: string): void => {
      const result = expectRefusal(target(), 'import_grid', { csv: head + body }, code);
      expect(result.document).toEqual(target());
      if (text !== undefined) expect(result.summary).toContain(text);
    };
    refuse('axis,A,,0,0,0,0,,\n', 'CRD_GRID_IMPORT_INVALID', 'row 2');
    refuse('axis,A,,0,0,5,0,,\naxis,B,,0,0,x,0,,\n', 'CRD_GRID_IMPORT_INVALID', 'row 3');
    refuse('axis,A,,0,0,5,0,,\naxis,A,,0,1,5,1,,\n', 'CRD_NAME_DUPLICATE');
    refuse('axis,A,,0,0,5,0,,\naxis,B,,5,0,0,0,,\n', 'CRD_NAME_DUPLICATE');
    refuse('plane,P,,,,,,100,NOSYS\n', 'CRD_SYSTEM_UNKNOWN');
    refuse('plane,P,,,,,,,\n', 'CRD_GRID_IMPORT_INVALID');
    refuse('wall,P,,,,,,,\n', 'CRD_GRID_IMPORT_INVALID', 'unknown table');
    refuse('radial,R,,0,0,,,,\n', 'CRD_GRID_IMPORT_INVALID');
    refuse('radial,R,,0,0,,,,\nangle,R,,,,,,0,\nradius,R,,,,,,-5,\n', 'CRD_GRID_IMPORT_INVALID', 'radii must be > 0');
    refuse('radial,R,,0,0,,,,\nangle,R,,,,,,0,\nangle,R,,,,,,360,\nradius,R,,,,,,5,\n', 'CRD_GRID_IMPORT_INVALID', 'distinct');
    refuse('radial,R,A,0,0,,,,\nangle,R,A,,,,,0,\nangle,R,,,,,,90,\nradius,R,,,,,,5,\n', 'CRD_GRID_IMPORT_INVALID', 'labels');
    refuse('angle,R,,,,,,0,\n', 'CRD_GRID_IMPORT_INVALID', 'no radial row');
    refuse('', 'CRD_GRID_IMPORT_INVALID', 'no rows');
  });

  it('refuses existing names, non-mm documents, missing / double sources and unreadable files', () => {
    const doc = scene();
    const csv = tableOf(doc, 'csv').files[0]?.content;
    expectRefusal(doc, 'import_grid', { csv }, 'CRD_NAME_DUPLICATE');
    expectRefusal({ ...doc, units: 'm' }, 'import_grid', { csv }, 'CRD_UNITS_UNSUPPORTED');
    expectRefusal({ ...doc, units: 'm' }, 'export_grid', {}, 'CRD_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'import_grid', {}, 'CRD_GRID_IMPORT_INVALID');
    expectRefusal(doc, 'import_grid', { csv, xlsxBase64: 'AA==' }, 'CRD_GRID_IMPORT_INVALID');
    expectRefusal(doc, 'import_grid', { xlsxBase64: '***' }, 'CRD_GRID_IMPORT_INVALID');
    expectRefusal(doc, 'import_grid', { xlsxBase64: 'AAAA' }, 'CRD_GRID_IMPORT_INVALID');
    expectRefusal(doc, 'import_grid', { csv: 'name,value\nx,1\n' }, 'CRD_GRID_IMPORT_INVALID');
    expectRefusal(doc, 'import_grid', { csv: '"unterminated' }, 'CRD_GRID_IMPORT_INVALID');
    expect(readGridTable({ csv: '' }).ok).toBe(false);
  });

  it('imports only planes (no axes) without touching the building and keeps the file name option', () => {
    const planes = apply(createEmptyDocument(), 'add_elevation_plane', { name: 'P1', elevationMm: 10 });
    const csv = tableOf(planes, 'csv').files[0]?.content;
    const back = execute(createEmptyDocument(), 'import_grid', { csv });
    expect(back.affected).toHaveLength(1);
    expect(data<Exported>(planes, 'export_grid', { fileName: 'a/b' }).files[0]?.fileName).toBe('a_b.csv');
  });

  it('imports a single axis and then more axes after it, continuing the numbering', () => {
    const head = 'table,name,label,x1,y1,x2,y2,value,system\n';
    const one = apply(createEmptyDocument(), 'import_grid', { csv: `${head}axis,A,,0,0,5000,0,,\n` });
    expect(axesOf(one)).toEqual(['A:0,0>5000,0']);
    const more = apply(one, 'import_grid', { csv: `${head}axis,B,,0,1000,5000,1000,,\naxis,C,,0,2000,5000,2000,,\n` });
    expect(axesOf(more).sort()).toEqual(['A:0,0>5000,0', 'B:0,1000>5000,1000', 'C:0,2000>5000,2000']);
    expect(Object.keys(getBuilding(more).elements).sort()).toEqual(['grid-1', 'grid-2', 'grid-3']);
    expect(execute(createEmptyDocument(), 'import_grid', { csv: head }).rejected).toBe(true);
  });
});
