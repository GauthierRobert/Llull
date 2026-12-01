/**
 * The equipment, nozzle and hierarchy sheets of the package (plant 11 S3D, TECHNICAL_SPEC §5.8): fixed columns, rows in the natural order of tags, as
 * CSV text or an XLSX workbook (profile `equipment.sheetFormat`).
 * @invariant byte-identical for the same views, tables and format
 */

import { toCsv, type CsvCell } from '@lib/csv';
import { sha256Hex } from '@lib/sha256';
import { uint8ArrayToBase64 } from '@lib/base64';
import { xlsxSheetName, xlsxWrite } from '@lib/xlsxWrite';
import { ancestry } from '../../../data/hierarchy';
import { getPlantData } from '../../../data/model';
import type { CadDocument } from '@core/model/types';
import type { MappingTableKind, S3dModel } from '../model';
import { lookupRow, rowText } from '../view';
import { codelistDefault, codelistValue, type CodelistValue } from './codelists';
import type { EquipmentView, NozzleView } from './equipmentView';
import { metresCell, roundTo, unitCell } from './frame';

const WEIGHT_DECIMALS = 3;
import { systemPathOf } from './hierarchyRows';

export interface Sheet {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CsvCell[])[];
}

export const EQUIPMENT_COLUMNS = [
  'Tag',
  'Class',
  'S3dPartClass',
  'S3dPartNumber',
  'Mode',
  'SystemPath',
  'PermissionGroup',
  'E_m',
  'N_m',
  'El_m',
  'RotationDeg',
  'DatumDescription',
  'OperatingWeight_kg',
  'GeometryFile',
  'Unverified',
] as const;

export const NOZZLE_COLUMNS = [
  'EquipmentTag',
  'NozzleMark',
  'PortId',
  'E_m',
  'N_m',
  'El_m',
  'DirX',
  'DirY',
  'DirZ',
  'SecX',
  'SecY',
  'SecZ',
  'NPD',
  'NpdUnit',
  'EndPreparation',
  'PressureRating',
  'EndPractice',
  'ScheduleThickness',
  'EndStandard',
  'FlowDirection',
  'PipingSpec',
  'Defaulted',
] as const;

export const HIERARCHY_COLUMNS = ['LlullNode', 'Kind', 'S3dSystemPath', 'PermissionGroup'] as const;

const tableUnverified = (s3d: S3dModel, kind: MappingTableKind): boolean => s3d.tables[kind]?.unverified === true;

/** The codelist values of one nozzle, as the nozzle sheet writes them; `defaulted` lists the fields taken from an `isDefault` row. */
export interface NozzleCodelists {
  readonly npdUnit: CodelistValue;
  readonly endPreparation: CodelistValue;
  readonly pressureRating: CodelistValue;
  readonly flowDirection: CodelistValue;
  readonly endPractice: CodelistValue;
  readonly scheduleThickness: CodelistValue;
  readonly endStandard: CodelistValue;
}

export function nozzleCodelists(s3d: S3dModel, nozzle: NozzleView): NozzleCodelists {
  return {
    npdUnit: codelistValue(s3d, 'NpdUnit', s3d.profile.units.npdSystem),
    endPreparation: codelistValue(s3d, 'EndPreparation', nozzle.facing),
    pressureRating: codelistValue(s3d, 'PressureRating', nozzle.rating),
    flowDirection: codelistValue(s3d, 'FlowDirection', nozzle.flow),
    endPractice: codelistDefault(s3d, 'EndPractice'),
    scheduleThickness: codelistDefault(s3d, 'ScheduleThickness'),
    endStandard: codelistDefault(s3d, 'EndStandard'),
  };
}

const DEFAULTED_FIELDS = [
  ['EndPractice', 'endPractice'],
  ['ScheduleThickness', 'scheduleThickness'],
  ['EndStandard', 'endStandard'],
] as const;

/** Names of the nozzle fields filled from a codelist default (`Defaulted` column, S3D-EQP-05). */
export const defaultedFields = (lists: NozzleCodelists): string[] =>
  DEFAULTED_FIELDS.flatMap(([column, key]) => (lists[key].defaulted ? [column] : []));

/** One row per equipment; `geometryFiles` maps a tag to the geometry file written for it (sheet-relative path), absent = none written. */
export function equipmentSheet(
  doc: CadDocument,
  s3d: S3dModel,
  views: readonly EquipmentView[],
  geometryFiles: ReadonlyMap<string, string>,
): Sheet {
  const data = getPlantData(doc);
  const rows = views.map((view): CsvCell[] => {
    const classRow = lookupRow(s3d, 'equipment_class', { llullClass: view.className });
    const system = systemPathOf(s3d, data, view.plantObject);
    return [
      view.tag,
      view.className,
      rowText(classRow, 's3dPartClass'),
      rowText(classRow, 's3dPartNumber'),
      rowText(classRow, 'mode'),
      system?.path ?? '',
      system?.permissionGroup ?? '',
      metresCell(view.positionM[0]),
      metresCell(view.positionM[1]),
      metresCell(view.positionM[2]),
      view.rotationDeg,
      `plan location of the equipment frame at the bottom of support, level ${view.levelName}`,
      roundTo(view.element.weight, WEIGHT_DECIMALS),
      geometryFiles.get(view.tag) ?? '',
      tableUnverified(s3d, 'equipment_class') || tableUnverified(s3d, 'hierarchy'),
    ];
  });
  return { columns: EQUIPMENT_COLUMNS, rows };
}

/** One row per nozzle, in the order of the equipment tags then the nozzle marks. */
export function nozzleSheet(s3d: S3dModel, views: readonly EquipmentView[]): Sheet {
  const rows = views.flatMap((view) =>
    view.nozzles.map((nozzle): CsvCell[] => {
      const lists = nozzleCodelists(s3d, nozzle);
      return [
        view.tag,
        nozzle.mark,
        nozzle.portId,
        metresCell(nozzle.positionM[0]),
        metresCell(nozzle.positionM[1]),
        metresCell(nozzle.positionM[2]),
        unitCell(nozzle.direction[0]),
        unitCell(nozzle.direction[1]),
        unitCell(nozzle.direction[2]),
        unitCell(nozzle.secondary[0]),
        unitCell(nozzle.secondary[1]),
        unitCell(nozzle.secondary[2]),
        nozzle.npd,
        lists.npdUnit.value,
        lists.endPreparation.value,
        lists.pressureRating.value,
        lists.endPractice.value,
        lists.scheduleThickness.value,
        lists.endStandard.value,
        lists.flowDirection.value,
        nozzle.pipingSpec,
        defaultedFields(lists).join(';'),
      ];
    }),
  );
  return { columns: NOZZLE_COLUMNS, rows };
}

/** One row per hierarchy row used by an equipment (its plant object's node or the nearest mapped ancestor), in the table's order. */
export function hierarchySheet(doc: CadDocument, s3d: S3dModel, views: readonly EquipmentView[]): Sheet {
  const data = getPlantData(doc);
  const used = new Map<string, readonly CsvCell[]>();
  for (const view of views) {
    const system = systemPathOf(s3d, data, view.plantObject);
    if (system === null || used.has(system.node)) continue;
    const node = ancestry(data, view.plantObject?.hierarchyId ?? '').find((candidate) => candidate.code === system.nodeCode);
    used.set(system.node, [system.node, node?.kind ?? '', system.path, system.permissionGroup]);
  }
  const order = (s3d.tables.hierarchy?.rows ?? []).map((row) => String(row['llullNode']));
  const rows = [...used.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([, row]) => row);
  return { columns: HIERARCHY_COLUMNS, rows };
}

export interface SheetFile {
  readonly name: string;
  readonly format: 'csv' | 'xlsx';
  readonly content?: string;
  readonly base64?: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly rows: number;
}

const encoder = new TextEncoder();

/** `folder/<base>.csv` as text, or `folder/<base>.xlsx` as base64 (one worksheet named after the base). */
export function sheetFile(base: string, sheet: Sheet, format: 'csv' | 'xlsx'): SheetFile {
  if (format === 'csv') {
    const content = toCsv(sheet.columns, sheet.rows);
    return {
      name: `${base}.csv`,
      format,
      content,
      sha256: sha256Hex(content),
      bytes: encoder.encode(content).length,
      rows: sheet.rows.length,
    };
  }
  const short = base.split('/').at(-1) ?? base;
  const bytes = xlsxWrite([
    { name: xlsxSheetName(short, []), columns: sheet.columns.map((header) => ({ header })), rows: sheet.rows.map((row) => [...row]) },
  ]);
  return {
    name: `${base}.xlsx`,
    format,
    base64: uint8ArrayToBase64(bytes),
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
    rows: sheet.rows.length,
  };
}
