/** Fixtures of the S3D interop tests (plant 11 S3D): the validation pack data files and small documents with a profile, tables, equipment, members. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../../helpers/commandAssertions';
import type { MappingTableKind } from '@aec/plant/interop/s3d/model';

export const PACK = path.resolve(__dirname, '../../../../../docs/plant/11-smart3d-interop/validation');

export const packText = (file: string): string => readFileSync(path.join(PACK, file), 'utf8');
export const packJson = <T = Record<string, unknown>>(file: string): T => JSON.parse(packText(file)) as T;

interface MappingExample {
  tables: Record<string, { rows: Record<string, string | number | boolean>[] }>;
}
export const mappingExample = (): MappingExample => packJson<MappingExample>('data/mapping_example.json');

/** Empty mm document with the default S3D profile. */
export const profileDocument = (profile: Record<string, unknown> = {}): CadDocument =>
  apply(apply(createEmptyDocument(), 'set_units', { units: 'mm' }), 'set_s3d_profile', { profile });

/** Loads the rows of the example table `kind` (or `rows`) into the document. */
export const withTable = (
  doc: CadDocument,
  kind: MappingTableKind,
  rows: Record<string, string | number | boolean>[] = mappingExample().tables[kind]?.rows ?? [],
  unverified = false,
): CadDocument => apply(doc, 'import_s3d_mapping', { table: kind, format: 'json', mode: 'apply', rows, unverified });

export function addEquipment(doc: CadDocument, mark: string, x = 0): CadDocument {
  return apply(doc, 'add_equipment', { name: `eq ${mark}`, mark, location: [x, 0], size: [1000, 1000, 1000] });
}

export function addMember(doc: CadDocument, params: Record<string, unknown> = {}): CadDocument {
  return apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 3000], end: [4000, 0, 3000], ...params });
}
