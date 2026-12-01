/** Plant 11 S3D M5: the L4 checks of the package's own files (sheets re-read with the CSV / XLSX readers, STEP envelope) and the scope of the piping route. */

import { describe, expect, it } from 'vitest';
import { uint8ArrayToBase64 } from '@lib/base64';
import { sha256Hex } from '@lib/sha256';
import { xlsxWrite } from '@lib/xlsxWrite';
import { sheetCheck, stepParseError } from '@aec/plant/interop/s3d/package/equipmentRoute';
import type { Sheet, SheetFile } from '@aec/plant/interop/s3d/equipment/sheets';
import { sheetFile } from '@aec/plant/interop/s3d/equipment/sheets';
import { apply } from '../../../../helpers/commandAssertions';
import { equipmentDocument, packageOf } from './equipmentFixtures';

const sheet: Sheet = {
  columns: ['Tag', 'Class'],
  rows: [
    ['P-101', 'Pump'],
    ['V-101', 'Vessel'],
  ],
};

const csv = (content: string): SheetFile => ({
  name: 'x.csv',
  format: 'csv',
  content,
  sha256: sha256Hex(content),
  bytes: content.length,
  rows: 2,
});
const xlsx = (base64: string): SheetFile => ({ name: 'x.xlsx', format: 'xlsx', base64, sha256: 'x', bytes: 1, rows: 2 });
const again = (file: SheetFile): SheetFile => file;

describe('sheet self-check (L4)', () => {
  it('passes a sheet that re-reads with its header and row count', () => {
    const file = sheetFile('x', sheet, 'csv');
    expect(sheetCheck(file, sheet, sheetFile('x', sheet, 'csv'))).toEqual({ parseError: null, mismatches: [], stable: true });
    const book = sheetFile('x', sheet, 'xlsx');
    expect(sheetCheck(book, sheet, sheetFile('x', sheet, 'xlsx'))).toEqual({ parseError: null, mismatches: [], stable: true });
  });

  it('reports a CSV that does not parse, a wrong row count, a wrong header and an unstable second write', () => {
    expect(sheetCheck(csv('"open'), sheet, again(csv('"open'))).parseError).toContain('CSV_UNTERMINATED_QUOTE');
    expect(sheetCheck(csv('Tag,Class\nP-101,Pump\n'), sheet, again(csv('Tag,Class\nP-101,Pump\n'))).mismatches).toEqual([
      'rows: written 2, read 1',
    ]);
    expect(sheetCheck(csv('A,B\nP-101,Pump\nV-101,Vessel\n'), sheet, again(csv('A,B\nP-101,Pump\nV-101,Vessel\n'))).mismatches).toEqual([
      'header row differs from the sheet columns',
    ]);
    expect(sheetCheck(csv('Tag,Class\n'), { ...sheet, rows: [] }, csv('Tag,Class\nx,y\n')).stable).toBe(false);
  });

  it('reports a workbook that is not base64, not a workbook, without a worksheet, or with another row count', () => {
    expect(sheetCheck(xlsx('***'), sheet, xlsx('***')).parseError).toBe('the workbook is not base64');
    expect(sheetCheck(xlsx('AAAA'), sheet, xlsx('AAAA')).parseError).toContain('XLSX_');
    const other = xlsxWrite([{ name: 'S', columns: [{ header: 'Tag' }], rows: [['a']] }]);
    expect(sheetCheck(xlsx(uint8ArrayToBase64(other)), sheet, xlsx(uint8ArrayToBase64(other))).mismatches).toEqual([
      'rows: written 2, read 1',
    ]);
  });
});

describe('STEP envelope check (L0 / L4 of the geometry files)', () => {
  const step = (body: string): string => `ISO-10303-21;\nHEADER;\n${body}ENDSEC;\nDATA;\n`;

  it('accepts an envelope with a schema and records, and names what is missing otherwise', () => {
    const good = `${step("FILE_SCHEMA(('AP242'));\n")}#1 = PRODUCT_CONTEXT('',#2,'mechanical');\n#2 = APPLICATION_CONTEXT('x');\nENDSEC;\nEND-ISO-10303-21;`;
    expect(stepParseError(good)).toBeNull();
    expect(stepParseError('not a step file')).toContain('envelope');
    expect(stepParseError(`${step('')}ENDSEC;\nEND-ISO-10303-21;`)).toBe('no FILE_SCHEMA');
    expect(stepParseError(`${step("FILE_SCHEMA(('AP242'));\n")}ENDSEC;\nEND-ISO-10303-21;`)).toBe('the DATA section holds no record');
  });
});

describe('piping route scope', () => {
  it('limits the PCF files to the routed lines of the hierarchy node, and none is a refusal of the empty route', () => {
    const doc = equipmentDocument();
    const lineId = Object.keys(doc.plant?.piping?.lines ?? {})[0] ?? '';
    const assigned = apply(doc, 'assign_plant_object', {
      target: lineId,
      className: 'ProcessLine',
      hierarchy: 'U10',
      tagFields: { seq: 1 },
      properties: {},
    });
    expect(assigned.plant?.data?.objectOrder.length).toBe(3);
    const unmapped = packageOf(assigned, { routes: ['piping'], scope: 'U10', force: true, forceReason: 'spec not mapped in this fixture' });
    expect(unmapped.result.rejected, unmapped.result.summary).toBeUndefined();
    expect(unmapped.data.files.some((file) => file.name.startsWith('piping/') && file.name.endsWith('.pcf'))).toBe(true);
    const none = packageOf(doc, { routes: ['piping'], scope: 'U10' });
    expect(none.result.error?.code).toBe('S3D_ROUTE_EMPTY');
  });
});
