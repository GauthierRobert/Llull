/** Fixtures of the S3D reference-IFC tests (plant 11 S3D M2): a small building with equipment, a profile with a plant offset, optional hierarchy table. */

import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { IfcExport } from '@aec/building/exchange/ifcBuild';
import type { IfcS3dData } from '@aec/building/exchange/ifcS3dExport';
import { apply } from '../../../../helpers/commandAssertions';
import { addEquipment, assignPump, libraryDocument } from '../../data/dataFixtures';
import { withTable } from './s3dFixtures';

export const OFFSET = [512000, 5600000, 100] as const;

export type S3dIfc = IfcExport & { s3d: IfcS3dData };

/** mm document: one level, a wall run, a pump block and a box (both unclassified equipment), the S3D profile with the UTM-size offset. */
export function referenceDocument(origin: Record<string, unknown> = {}): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  doc = apply(doc, 'draw_walls', {
    points: [
      [0, 0],
      [6000, 0],
      [6000, 4000],
    ],
  });
  doc = addEquipment(doc, { mark: 'P-101', location: [1000, 1000] }).doc;
  doc = addEquipment(doc, { name: 'Box', mark: '', location: [3000, 2000] }).doc;
  return apply(doc, 'set_s3d_profile', {
    profile: { origin: { offsetM: [...OFFSET], rotationDeg: 0, mode: 'site_placement', ...origin } },
  });
}

/** Library + hierarchy document with a classified pump, the profile and a `hierarchy` row for the unit U10. */
export function classifiedDocument(): CadDocument {
  const { doc, id } = addEquipment(libraryDocument(), { mark: 'EQ1' });
  const assigned = assignPump(doc, id).doc;
  const profiled = apply(assigned, 'set_s3d_profile', { profile: {} });
  return withTable(profiled, 'hierarchy', [{ llullNode: 'S1/P1/U10', s3dSystemPath: 'Refinery\\North Area\\Unit 10' }], true);
}

const exportS3d = (doc: CadDocument, params: Record<string, unknown> = {}): CommandResult =>
  execute(doc, 'export_ifc', { profile: 's3d', timestamp: '2026-11-30T00:00:00', ...params });

export const s3dData = (doc: CadDocument, params: Record<string, unknown> = {}): S3dIfc => exportS3d(doc, params).data as S3dIfc;
