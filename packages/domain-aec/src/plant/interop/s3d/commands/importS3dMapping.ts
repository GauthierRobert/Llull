import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { canonicalJson } from '@lib/canonicalJson';
import { sha256Hex } from '@lib/sha256';
import { refuseS3d } from '../codes';
import { MAPPING_TABLE_KINDS, S3D_SCHEMA, getS3d, withS3d, type MappingRow, type MappingTable } from '../model';
import { normaliseRows, rowKey, sortRows } from '../mapping/tables';
import { readRows } from '../mapping/rowsSource';

const NAME = 'import_s3d_mapping';
const MAX_LISTED = 500;

/**
 * @affects mode apply: doc.plant.s3d.tables[table] (one feature step); mode preview: none (document unchanged)
 * @invariant rows are stored sorted by the key columns, keys unique; the source keeps name, sha256 and format, never the file; a table typed in by an agent or flagged unverified stays unverified (S3D-GEN-11); apply needs a profile (set_s3d_profile first)
 * @failure unreadable content -> S3D_MAPPING_FORMAT; apply with 0 accepted rows -> S3D_MAPPING_EMPTY; apply without a profile -> S3D_PROFILE_MISSING; rows rejected per row (S3D_MAPPING_COLUMN, S3D_MAPPING_DUPLICATE) and listed in data.rejected
 */
export const importS3dMapping = defineCommand({
  name: NAME,
  description:
    "Import one project mapping table of the Smart 3D interop (the client's names for specs, components, sizes, steel sections, grades, member types, codelist values, equipment classes and hierarchy nodes) " +
    'from CSV text, an .xlsx file (base64) or JSON rows. llull never invents a name: a missing row later becomes a finding. Columns per table: ' +
    'spec (llullSpec -> s3dSpec); component (pcfType, endType, llullKey -> s3dShortCode, commodityCode?, skey?; `*` is a wildcard); size (s3dSpec, npdSystem in|mm, npd number: presence = allowed); ' +
    'section (llullSection -> s3dSection, standard?); material (llullGrade -> s3dMaterial, s3dGrade); member_type (llullRole -> s3dTypeCategory, s3dType); ' +
    'codelist (codelist EndPreparation|PressureRating|EndPractice|ScheduleThickness|EndStandard|FlowDirection|NpdUnit, llullValue -> s3dValue, isDefault?); ' +
    'equipment_class (llullClass -> mode catalog|designed|imported_shape|catalog_pack, s3dPartClass?, s3dPartNumber?); hierarchy (llullNode code or path -> s3dSystemPath "Plant\\Area\\Unit", permissionGroup?). ' +
    'mode preview (default) changes nothing and returns data = { table, accepted, rejected [{ row, code, column, message }], rejectedCount, rows (first 500), hash, documentChanged false }. ' +
    'mode apply stores the accepted rows as ONE undoable step (merge replace (default): the table becomes the file; merge: new keys are added, equal keys take the file row); rows are stored sorted by key. ' +
    'Per-row rejections: S3D_MAPPING_COLUMN (unknown, missing or ill-typed column; an unknown column is rejected once at the header, row 1, and dropped), S3D_MAPPING_DUPLICATE (a key twice: the first row wins). ' +
    'Refusals: S3D_MAPPING_FORMAT (content missing or unreadable), S3D_MAPPING_EMPTY (apply with 0 accepted rows), S3D_PROFILE_MISSING (apply before set_s3d_profile). ' +
    'A table is marked unverified when `unverified` is true; set it for example or hand-typed tables (S3D-GEN-11 warns); false for a table exported from the client catalogue. Next: check_s3d_export.',
  params: z.object({
    table: z.enum(MAPPING_TABLE_KINDS).describe('Which mapping table the rows belong to.'),
    format: z
      .enum(['csv', 'json', 'xlsx'])
      .describe('csv: rows in `content` (header row first); json: rows in `rows`; xlsx: workbook in `base64`.'),
    content: z.string().max(40_000_000).optional().describe('format csv: the CSV text, first row = column names, delimiter , ; or tab.'),
    base64: z
      .string()
      .max(60_000_000)
      .optional()
      .describe('format xlsx: the .xlsx file, base64; the first visible sheet unless `sheet` is given.'),
    rows: z
      .array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])))
      .max(200_000)
      .optional()
      .describe('format json: one object per row, column name -> value.'),
    sheet: z.string().optional().describe('format xlsx: sheet name (default the first visible sheet).'),
    mode: z
      .enum(['preview', 'apply'])
      .optional()
      .describe('preview (default): validate and report, document unchanged. apply: store the accepted rows.'),
    merge: z
      .enum(['replace', 'merge'])
      .optional()
      .describe(
        'apply only. replace (default): the table becomes exactly the accepted rows. merge: keep existing rows with other keys; a file row replaces the row with its key.',
      ),
    sourceName: z.string().max(200).optional().describe('Name recorded as the source of the table (default "<format> import").'),
    unverified: z
      .boolean()
      .optional()
      .describe(
        'true (default): the names were not checked against the Smart 3D catalogue (S3D-GEN-11 warns). false: they come from the client catalogue export.',
      ),
  }),
  run: (doc, params): CommandResult => {
    const source = readRows(params);
    if (!source.ok) return refuseS3d(doc, NAME, 'S3D_MAPPING_FORMAT', source.message, [], source.paths);
    const { accepted, rejected } = normaliseRows(params.table, source.rows, source.headerRow);
    const mode = params.mode ?? 'preview';
    const current = getS3d(doc);
    const previous = current?.tables[params.table];
    const incomingKeys = new Set(accepted.map((incoming) => rowKey(params.table, incoming)));
    const kept: MappingRow[] =
      params.merge === 'merge' && previous !== undefined ? previous.rows.filter((row) => !incomingKeys.has(rowKey(params.table, row))) : [];
    const rows = sortRows(params.table, [...kept, ...accepted]);
    const hash = `sha256:${sha256Hex(canonicalJson(rows))}`;
    const listing = {
      table: params.table,
      accepted: accepted.length,
      rejected: rejected.slice(0, MAX_LISTED),
      rejectedCount: rejected.length,
      hash,
    };
    const head = `${NAME} ${params.table}: ${accepted.length} row(s) accepted, ${rejected.length} rejected`;
    if (mode === 'preview')
      return report(doc, `${head}; preview, document unchanged.`, { ...listing, rows: rows.slice(0, MAX_LISTED), documentChanged: false });
    if (current === null)
      return refuseS3d(
        doc,
        NAME,
        'S3D_PROFILE_MISSING',
        'apply needs an S3D profile: no default is assumed silently',
        [],
        ['plant.s3d.profile'],
      );
    if (accepted.length === 0)
      return refuseS3d(
        doc,
        NAME,
        'S3D_MAPPING_EMPTY',
        `no row of the ${params.table} file was accepted (${rejected.length} rejected${rejected[0] === undefined ? '' : `, first: ${rejected[0].message}`})`,
        [],
        ['rows'],
        { rejected: rejected.slice(0, 50), rejectedCount: rejected.length },
      );
    const table: MappingTable = {
      kind: params.table,
      rows,
      source: { name: params.sourceName ?? `${params.format} import`, sha256: source.sha256, format: params.format },
      unverified: params.unverified ?? true,
    };
    const next = withS3d(doc, { schema: S3D_SCHEMA, profile: current.profile, tables: { ...current?.tables, [params.table]: table } });
    return {
      document: next,
      summary: `${head}; ${params.table} table stored with ${rows.length} row(s)${table.unverified ? ', unverified' : ''}.`,
      affected: [],
      data: { ...listing, rows: rows.slice(0, MAX_LISTED), stored: rows.length, unverified: table.unverified, documentChanged: true },
    };
  },
});
