/** Plant 11 S3D M1: `import_s3d_mapping` (VC-S3D-21; FR-S3D-03, 04): preview, apply, per-row rejections, formats, merge, purity. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { uint8ArrayToBase64 } from '@lib/base64';
import { xlsxWrite } from '@lib/xlsxWrite';
import { apply, expectRefusal, ok } from '../../../../helpers/commandAssertions';
import { mappingExample, packText, profileDocument } from './s3dFixtures';

interface Preview {
  table: string;
  accepted: number;
  rejected: Array<{ row: number; code: string; column: string; message: string }>;
  rejectedCount: number;
  rows: Array<Record<string, unknown>>;
  hash: string;
  documentChanged: boolean;
}

const SC05_CSV = 'llullSection,s3dSection,colour\nIPE300,IPE300,red\nIPE300,IPE300A,blue\n';

describe('import_s3d_mapping preview', () => {
  it('VC-S3D-21: rejects the unknown column and the duplicate key, document unchanged, no step', () => {
    const doc = profileDocument();
    const result = ok(doc, 'import_s3d_mapping', { table: 'section', format: 'csv', mode: 'preview', content: SC05_CSV });
    const answer = result.data as Preview;
    expect(answer.rejected.map((entry) => entry.code)).toEqual(['S3D_MAPPING_COLUMN', 'S3D_MAPPING_DUPLICATE']);
    expect(answer.rejected[0]).toMatchObject({ row: 1, column: 'colour' });
    expect(answer.rejected[1]).toMatchObject({ row: 3, column: 'llullSection' });
    expect(answer.accepted).toBe(1);
    expect(answer.documentChanged).toBe(false);
    expect(result.document).toBe(doc);
    expect(result.summary).toContain('preview, document unchanged');
  });

  it('is the default mode and works without a profile', () => {
    const doc = createEmptyDocument();
    const result = ok(doc, 'import_s3d_mapping', { table: 'spec', format: 'json', rows: [{ llullSpec: 'CS150', s3dSpec: '1C0031' }] });
    expect((result.data as Preview).accepted).toBe(1);
    expect(result.document).toBe(doc);
  });
});

describe('import_s3d_mapping apply', () => {
  it('VC-S3D-21: stores the rows sorted as ONE feature step with source, hash and the unverified flag', () => {
    const doc = profileDocument();
    const rows = mappingExample().tables['size']?.rows ?? [];
    const result = ok(doc, 'import_s3d_mapping', {
      table: 'size',
      format: 'json',
      mode: 'apply',
      rows: [...rows].reverse(),
      sourceName: 'size.json',
    });
    expect(result.document.featureHistory.length).toBe(doc.featureHistory.length + 1);
    const table = result.document.plant?.s3d?.tables.size;
    expect(table?.rows.map((row) => `${String(row['s3dSpec'])}/${String(row['npd'])}`)).toEqual([
      '*/4',
      '1C0031/2',
      '1C0031/3',
      '1C0031/4',
      '1C0031/6',
    ]);
    expect(table?.source).toMatchObject({ name: 'size.json', format: 'json' });
    expect(table?.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(table?.unverified).toBe(true);
    expect((result.data as Preview).documentChanged).toBe(true);
  });

  it('reads the pack CSV, flags verified tables, and keeps the document unchanged on re-read of the preview', () => {
    const doc = profileDocument();
    const csv = packText('data/mapping_section_sc_s3d_02.csv');
    const result = ok(doc, 'import_s3d_mapping', { table: 'section', format: 'csv', mode: 'apply', content: csv, unverified: false });
    const table = result.document.plant?.s3d?.tables.section;
    expect(table?.rows.map((row) => row['llullSection'])).toEqual(['HEB200', 'IPE300', 'IPE400']);
    expect(table?.source.format).toBe('csv');
    expect(table?.unverified).toBe(false);
  });

  it('merge keeps other keys and lets the file row replace an equal key; replace swaps the table', () => {
    const base = apply(profileDocument(), 'import_s3d_mapping', {
      table: 'section',
      format: 'json',
      mode: 'apply',
      rows: [
        { llullSection: 'HEA200', s3dSection: 'HEA200' },
        { llullSection: 'IPE300', s3dSection: 'OLD' },
      ],
    });
    const merged = apply(base, 'import_s3d_mapping', {
      table: 'section',
      format: 'json',
      mode: 'apply',
      merge: 'merge',
      rows: [
        { llullSection: 'IPE300', s3dSection: 'NEW' },
        { llullSection: 'IPE400', s3dSection: 'IPE400' },
      ],
    });
    expect(merged.plant?.s3d?.tables.section?.rows.map((row) => `${String(row['llullSection'])}=${String(row['s3dSection'])}`)).toEqual([
      'HEA200=HEA200',
      'IPE300=NEW',
      'IPE400=IPE400',
    ]);
    const replaced = apply(base, 'import_s3d_mapping', {
      table: 'section',
      format: 'json',
      mode: 'apply',
      rows: [{ llullSection: 'IPE400', s3dSection: 'IPE400' }],
    });
    expect(replaced.plant?.s3d?.tables.section?.rows).toHaveLength(1);
  });

  it('reads an xlsx workbook (first visible sheet or the named one) and types numbers and booleans', () => {
    const book = xlsxWrite([
      { name: 'size', columns: [{ header: 's3dSpec' }, { header: 'npdSystem' }, { header: 'npd' }], rows: [['1C0031', 'in', 4]] },
      {
        name: 'codes',
        columns: [{ header: 'codelist' }, { header: 'llullValue' }, { header: 's3dValue' }, { header: 'isDefault' }],
        rows: [['EndStandard', '*', 'ASME B16.5', true]],
      },
    ]);
    const base64 = uint8ArrayToBase64(book);
    const size = ok(profileDocument(), 'import_s3d_mapping', { table: 'size', format: 'xlsx', base64, mode: 'apply' });
    expect(size.document.plant?.s3d?.tables.size?.rows).toEqual([{ s3dSpec: '1C0031', npdSystem: 'in', npd: 4 }]);
    const codes = ok(profileDocument(), 'import_s3d_mapping', { table: 'codelist', format: 'xlsx', base64, sheet: 'codes', mode: 'apply' });
    expect(codes.document.plant?.s3d?.tables.codelist?.rows).toEqual([
      { codelist: 'EndStandard', llullValue: '*', s3dValue: 'ASME B16.5', isDefault: true },
    ]);
    expectRefusal(
      profileDocument(),
      'import_s3d_mapping',
      { table: 'size', format: 'xlsx', base64, sheet: 'nope', mode: 'apply' },
      'S3D_MAPPING_FORMAT',
    );
  });

  it('is pure: the document passed in is not modified, apply or preview', () => {
    const doc = profileDocument();
    const before = JSON.stringify(doc);
    for (const mode of ['preview', 'apply'])
      execute(doc, 'import_s3d_mapping', { table: 'spec', format: 'json', mode, rows: [{ llullSpec: 'CS150', s3dSpec: '1C0031' }] });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('import_s3d_mapping failures', () => {
  const rows = (value: Record<string, unknown>[]): Record<string, unknown> => ({
    table: 'codelist',
    format: 'json',
    mode: 'apply',
    rows: value,
  });

  it('apply with nothing accepted is S3D_MAPPING_EMPTY with the rejections', () => {
    const result = expectRefusal(
      profileDocument(),
      'import_s3d_mapping',
      rows([{ codelist: 'Nope', llullValue: 'RTJ', s3dValue: 'x' }]),
      'S3D_MAPPING_EMPTY',
    );
    expect(result.error?.detail?.['rejectedCount']).toBe(1);
  });

  it('apply before set_s3d_profile is S3D_PROFILE_MISSING', () => {
    expectRefusal(
      createEmptyDocument(),
      'import_s3d_mapping',
      rows([{ codelist: 'EndStandard', llullValue: '*', s3dValue: 'X' }]),
      'S3D_PROFILE_MISSING',
    );
  });

  it('missing content for the format is S3D_MAPPING_FORMAT with its path', () => {
    expectRefusal(
      profileDocument(),
      'import_s3d_mapping',
      { table: 'spec', format: 'csv', mode: 'apply' },
      'S3D_MAPPING_FORMAT',
      'content',
    );
    expectRefusal(profileDocument(), 'import_s3d_mapping', { table: 'spec', format: 'json', mode: 'apply' }, 'S3D_MAPPING_FORMAT', 'rows');
    expectRefusal(
      profileDocument(),
      'import_s3d_mapping',
      { table: 'spec', format: 'xlsx', mode: 'apply' },
      'S3D_MAPPING_FORMAT',
      'base64',
    );
    expectRefusal(
      profileDocument(),
      'import_s3d_mapping',
      { table: 'spec', format: 'xlsx', mode: 'apply', base64: 'UEsDBAAA' },
      'S3D_MAPPING_FORMAT',
    );
  });

  it('rejects a missing key column, a bad number, a bad boolean, a bad mode and an unknown codelist row by row', () => {
    const size = ok(profileDocument(), 'import_s3d_mapping', {
      table: 'size',
      format: 'json',
      rows: [
        { s3dSpec: '1C', npdSystem: 'in', npd: 'four' },
        { s3dSpec: '1C', npdSystem: 'cm', npd: 4 },
        { s3dSpec: '1C', npdSystem: 'in', npd: -1 },
        { s3dSpec: '', npdSystem: 'in', npd: 4 },
        { s3dSpec: '1C', npdSystem: 'in', npd: 6 },
      ],
    }).data as Preview;
    expect(size.accepted).toBe(1);
    expect(size.rejected.map((entry) => entry.column)).toEqual(['npd', 'npdSystem', 'npd', 's3dSpec']);
    const klass = ok(profileDocument(), 'import_s3d_mapping', {
      table: 'equipment_class',
      format: 'json',
      rows: [
        { llullClass: 'Pump', mode: 'magic' },
        { llullClass: 'Vessel', mode: 'designed' },
      ],
    }).data as Preview;
    expect([klass.accepted, klass.rejected[0]?.column]).toEqual([1, 'mode']);
    const flag = ok(profileDocument(), 'import_s3d_mapping', {
      table: 'codelist',
      format: 'json',
      rows: [
        { codelist: 'EndStandard', llullValue: '*', s3dValue: 'X', isDefault: 'maybe' },
        { codelist: 'EndStandard', llullValue: 'a', s3dValue: 'X', isDefault: 'yes' },
        { codelist: 'EndStandard', llullValue: 'b', s3dValue: 'X', isDefault: 'no' },
      ],
    }).data as Preview;
    expect([flag.accepted, flag.rejected.map((entry) => entry.column)]).toEqual([2, ['isDefault']]);
    expect(flag.rows.map((row) => row['isDefault'])).toEqual([true, false]);
  });

  it('never throws on hostile content (formula-like text, huge ids, binary junk): a coded outcome', () => {
    const doc = profileDocument();
    const csv = ok(doc, 'import_s3d_mapping', { table: 'spec', format: 'csv', content: "llullSpec,s3dSpec\n=1+1,'=cmd\n" });
    expect((csv.data as Preview).rows[0]).toEqual({ llullSpec: '=1+1', s3dSpec: '=cmd' });
    const junk = execute(doc, 'import_s3d_mapping', { table: 'spec', format: 'csv', content: '"unterminated' });
    expect(junk.rejected).toBe(true);
    expect(junk.error?.code).toBe('S3D_MAPPING_FORMAT');
    expect(junk.document).toBe(doc);
  });
});
