/**
 * The equipment route of the package (plant 11 S3D, TECHNICAL_SPEC §5.8): the equipment, nozzle and hierarchy sheets (CSV or XLSX per profile), one STEP
 * file per tag at the local datum (kernel-optional), the object hashes of the change set, and the self-check of every file.
 * @invariant kernel-optional: without a kernel (or when the writer refuses a tag) the sheets are complete, GeometryFile is empty for that tag and the rules see the skipped tags (S3D-EQP-11)
 */

import { canonicalJson } from '@lib/canonicalJson';
import { readCsv } from '@lib/csvRead';
import { base64ToUint8Array } from '@lib/base64';
import { readXlsx } from '@lib/xlsxRead';
import { sha256Hex } from '@lib/sha256';
import { summarizeStep21 } from '@lib/step21/summary';
import type { EquipmentView } from '../equipment/equipmentView';
import { geometryFiles, type GeometryOutcome } from '../equipment/geometryFiles';
import { GEOMETRY_FOLDER } from '../equipment/fileNames';
import { equipmentSheet, hierarchySheet, nozzleSheet, sheetFile, type Sheet, type SheetFile } from '../equipment/sheets';
import { GEOMETRY_INTENT_NAME } from '../rules/eqp';
import type { WrittenFile, WrittenSelfCheck } from '../rules/types';
import type { ObjectHash } from './changeSet';
import { inFolder, textFile, type PackageFile } from './layout';
import type { RouteInput } from './routes';

export interface EquipmentRoute {
  readonly files: readonly PackageFile[];
  readonly objects: readonly ObjectHash[];
  readonly geometry: GeometryOutcome | null;
  /** The pseudo file S3D-EQP-11 reads: which geometry files were skipped and why. Not a file of the package. */
  readonly intent: WrittenFile;
}

/** Re-reads a sheet with the independent reader and compares header and row count with the model view (L4). */
export function sheetCheck(file: SheetFile, sheet: Sheet, again: SheetFile): WrittenSelfCheck {
  const stable = again.sha256 === file.sha256;
  if (file.format === 'csv') {
    const read = readCsv(file.content ?? '');
    if (!read.ok) return { parseError: `${read.code}: ${read.message}`, mismatches: [], stable };
    const mismatches: string[] = [];
    if (read.rows.length !== sheet.rows.length + 1) mismatches.push(`rows: written ${sheet.rows.length}, read ${read.rows.length - 1}`);
    if ((read.rows[0] ?? []).join(',') !== sheet.columns.join(',')) mismatches.push('header row differs from the sheet columns');
    return { parseError: null, mismatches, stable };
  }
  const bytes = base64ToUint8Array(file.base64 ?? '');
  const read = bytes === null ? null : readXlsx(bytes);
  if (read === null || !read.ok)
    return { parseError: read === null ? 'the workbook is not base64' : `${read.code}: ${read.message}`, mismatches: [], stable };
  const first = read.sheets[0];
  if (first === undefined) return { parseError: 'the workbook has no worksheet', mismatches: [], stable };
  const rows = first.rows.length - 1;
  return { parseError: null, mismatches: rows === sheet.rows.length ? [] : [`rows: written ${sheet.rows.length}, read ${rows}`], stable };
}

function sheetRecord(base: string, sheet: Sheet, format: 'csv' | 'xlsx'): PackageFile {
  const file = sheetFile(base, sheet, format);
  const selfCheck = sheetCheck(file, sheet, sheetFile(base, sheet, format));
  return {
    name: file.name,
    route: 'equipment',
    format: file.format,
    ...(file.content === undefined ? {} : { content: file.content }),
    ...(file.base64 === undefined ? {} : { base64: file.base64 }),
    sha256: file.sha256,
    bytes: file.bytes,
    rows: file.rows,
    selfCheck,
  };
}

/** Part 21 envelope, schema and record census of a STEP file, read by the independent core reader (it accepts the complex instances OpenCascade writes). */
export function stepParseError(content: string): string | null {
  const text = content.trim();
  if (!text.startsWith('ISO-10303-21;') || !text.endsWith('END-ISO-10303-21;'))
    return 'the Part 21 envelope (ISO-10303-21; ... END-ISO-10303-21;) is missing';
  const summary = summarizeStep21(content);
  if (summary.fileSchema === null) return 'no FILE_SCHEMA';
  return summary.records === 0 ? 'the DATA section holds no record' : null;
}

function geometryRecord(file: GeometryOutcome['files'][number]): PackageFile {
  return {
    ...textFile(file.name, 'equipment', 'step', file.content, {
      schema: 'AP242',
      selfCheck: { parseError: stepParseError(file.content), mismatches: [], stable: true },
      meta: { solidCount: file.solidCount, expected: file.expected, skippedEntities: file.skippedEntities, faceted: file.faceted },
    }),
  };
}

/** Object hashes: one per equipment tag over its equipment row and nozzle rows. */
function objectHashes(equipment: Sheet, nozzles: Sheet): ObjectHash[] {
  return equipment.rows.map((row) => {
    const tag = String(row[0]);
    const own = nozzles.rows.filter((nozzle) => nozzle[0] === tag);
    return { key: `equipment/${tag}`, sha256: sha256Hex(canonicalJson([row, ...own])) };
  });
}

export function equipmentRoute(input: RouteInput, views: readonly EquipmentView[]): EquipmentRoute {
  const { profile } = input.s3d;
  const geometry =
    profile.equipment.geometry === 'step'
      ? geometryFiles(input.doc, input.ctx, input.lookup, views, {
          timestamp: input.timestamp,
          forbiddenCharacters: profile.naming.forbiddenCharacters,
          confirm: input.confirm,
        })
      : null;
  const prefix = `${GEOMETRY_FOLDER}/`;
  const names = new Map((geometry?.files ?? []).map((file) => [file.tag, `geometry/${file.name.slice(prefix.length)}`]));
  const equipment = equipmentSheet(input.doc, input.s3d, views, names);
  const nozzles = nozzleSheet(input.s3d, views);
  const hierarchy = hierarchySheet(input.doc, input.s3d, views);
  const format = profile.equipment.sheetFormat;
  const files = [
    sheetRecord(inFolder('equipment', 'equipment'), equipment, format),
    sheetRecord(inFolder('equipment', 'nozzles'), nozzles, format),
    sheetRecord(inFolder('equipment', 'hierarchy'), hierarchy, format),
    ...(geometry?.files ?? []).map(geometryRecord),
  ];
  const intent: WrittenFile = {
    name: GEOMETRY_INTENT_NAME,
    route: 'equipment',
    format: 'text',
    content: '',
    selfCheck: { parseError: null, mismatches: [], stable: true },
    meta: { skipped: geometry?.skipped ?? [] },
  };
  return { files, objects: objectHashes(equipment, nozzles), geometry, intent };
}
