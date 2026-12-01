/**
 * Smart 3D interop model (plant 11 S3D, TECHNICAL_SPEC §3): the target profile and the project mapping tables, stored in `doc.plant.s3d`.
 * Plain JSON; every profile field has a named default (`DEFAULT_S3D_PROFILE`, AF-31); mapping rows are stored sorted by their key columns.
 */

import type { CadDocument } from '@core/model/types';

export const S3D_SCHEMA = 'llull-s3d/1';

export const MAPPING_TABLE_KINDS = [
  'spec',
  'component',
  'size',
  'section',
  'material',
  'member_type',
  'codelist',
  'equipment_class',
  'hierarchy',
] as const;
export type MappingTableKind = (typeof MAPPING_TABLE_KINDS)[number];

export type MappingValue = string | number | boolean;
export type MappingRow = Readonly<Record<string, MappingValue>>;

export interface MappingTable {
  readonly kind: MappingTableKind;
  /** Sorted by the table's key columns (`TABLE_COLUMNS[kind].keys`), keys unique. */
  readonly rows: readonly MappingRow[];
  readonly source: { readonly name: string; readonly sha256: string; readonly format: 'csv' | 'json' | 'xlsx' };
  /** True for the shipped example table and for rows an agent typed (AF-32): S3D-GEN-11 warns. */
  readonly unverified: boolean;
}

export interface TableColumns {
  readonly keys: readonly string[];
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

/** Columns of each mapping table (TECHNICAL_SPEC §3.2): key columns identify a row, required value columns must be present. */
export const TABLE_COLUMNS: Readonly<Record<MappingTableKind, TableColumns>> = {
  spec: { keys: ['llullSpec'], required: ['s3dSpec'], optional: [] },
  component: { keys: ['pcfType', 'endType', 'llullKey'], required: ['s3dShortCode'], optional: ['commodityCode', 'skey'] },
  size: { keys: ['s3dSpec', 'npdSystem', 'npd'], required: [], optional: [] },
  section: { keys: ['llullSection'], required: ['s3dSection'], optional: ['standard'] },
  material: { keys: ['llullGrade'], required: ['s3dMaterial', 's3dGrade'], optional: [] },
  member_type: { keys: ['llullRole'], required: ['s3dTypeCategory', 's3dType'], optional: [] },
  codelist: { keys: ['codelist', 'llullValue'], required: ['s3dValue'], optional: ['isDefault'] },
  equipment_class: { keys: ['llullClass'], required: ['mode'], optional: ['s3dPartClass', 's3dPartNumber'] },
  hierarchy: { keys: ['llullNode'], required: ['s3dSystemPath'], optional: ['permissionGroup'] },
};

export const CODELISTS = [
  'EndPreparation',
  'PressureRating',
  'EndPractice',
  'ScheduleThickness',
  'EndStandard',
  'FlowDirection',
  'NpdUnit',
] as const;
export type CodelistName = (typeof CODELISTS)[number];

export const EQUIPMENT_CLASS_MODES = ['catalog', 'designed', 'imported_shape', 'catalog_pack'] as const;

export type S3dSeverity = 'error' | 'warning' | 'info';

export interface S3dProfile {
  readonly target: { readonly product: 'smart3d'; readonly version: string; readonly sipVersion?: string };
  readonly units: { readonly length: 'mm' | 'm'; readonly npdSystem: 'in' | 'mm' };
  /** llull model origin -> plant global (E, N, El in metres) and a rotation about +Z (degrees, counter-clockwise). */
  readonly origin: {
    readonly offsetM: readonly [number, number, number];
    readonly rotationDeg: number;
    readonly mode: 'site_placement' | 'none';
  };
  /** S3D-GEN-03: a plant coordinate beyond this (metres) warns. */
  readonly coordinateLimitM: number;
  readonly ifc: { readonly schema: 'IFC4' | 'IFC2X3'; readonly maxFacetsPerProduct: number };
  readonly pcf: {
    readonly units: { readonly bore: 'INCH' | 'MM'; readonly coords: 'MM' | 'INCH' };
    readonly boreMode: 'nominal';
    readonly strictSkey: boolean;
    readonly itemCode: 'commodity' | 'llull' | 'none';
    /** e.g. `COMPONENT-ATTRIBUTE20`; absent = short codes only in the sidecar CSV (OQ-S3D-10). */
    readonly shortCodeAttribute?: string;
  };
  readonly steel: {
    readonly routes: readonly ('cis2' | 'sdnf')[];
    readonly cardinalPoints: readonly number[];
    readonly sdnfVersion: '3.0';
  };
  readonly equipment: {
    readonly nozzleDirection: 'outward';
    readonly geometry: 'step' | 'none';
    readonly catalogMode: 'reference' | 'catalog_pack';
    readonly bulkloadMode: 'append';
    readonly sheetFormat: 'csv' | 'xlsx';
  };
  readonly naming: { readonly maxNameLength: number; readonly forbiddenCharacters: string };
  /** Rule id -> severity override (FR-S3D-25): any rule may be raised, only an `overridable` rule may be lowered. */
  readonly severity: Readonly<Record<string, S3dSeverity>>;
}

export const DEFAULT_S3D_PROFILE: S3dProfile = {
  target: { product: 'smart3d', version: '14', sipVersion: '17' },
  units: { length: 'mm', npdSystem: 'in' },
  origin: { offsetM: [0, 0, 0], rotationDeg: 0, mode: 'site_placement' },
  coordinateLimitM: 1e5,
  ifc: { schema: 'IFC4', maxFacetsPerProduct: 50_000 },
  pcf: { units: { bore: 'INCH', coords: 'MM' }, boreMode: 'nominal', strictSkey: true, itemCode: 'commodity' },
  steel: { routes: ['cis2'], cardinalPoints: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], sdnfVersion: '3.0' },
  equipment: { nozzleDirection: 'outward', geometry: 'step', catalogMode: 'reference', bulkloadMode: 'append', sheetFormat: 'csv' },
  naming: { maxNameLength: 30, forbiddenCharacters: '\\/:*?"<>|' },
  severity: {},
};

export interface S3dModel {
  readonly schema: typeof S3D_SCHEMA;
  readonly profile: S3dProfile;
  readonly tables: Readonly<Partial<Record<MappingTableKind, MappingTable>>>;
}

/** The S3D slice, or null when no profile was ever set (S3D-GEN-01). */
export const getS3d = (doc: CadDocument): S3dModel | null => doc.plant?.s3d ?? null;

/** A new document with the S3D slice replaced (pure). */
export const withS3d = (doc: CadDocument, s3d: S3dModel): CadDocument => ({ ...doc, plant: { ...doc.plant, s3d } });
