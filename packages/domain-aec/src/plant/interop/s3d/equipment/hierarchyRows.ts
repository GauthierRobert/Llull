/** The `hierarchy` mapping row of a plant object (plant 11 S3D, S3D-DAT-01, TECHNICAL_SPEC §5.8): the nearest node at or above it that has a row. */

import { ancestry, pathOf } from '../../../data/hierarchy';
import type { PlantDataModel, PlantObject } from '../../../data/model';
import type { S3dModel } from '../model';
import { lookupRow, rowText } from '../view';

export interface SystemPath {
  /** `llullNode` of the row (the path or the code the row is keyed by). */
  readonly node: string;
  readonly nodeCode: string;
  /** `Plant\Area\Unit`. */
  readonly path: string;
  readonly permissionGroup: string;
}

/** The mapped system path of `object` (deepest node first, a `S1/P1/U10` path row before a code row); null without a plant object or a row. */
export function systemPathOf(s3d: S3dModel, data: PlantDataModel, object: PlantObject | null): SystemPath | null {
  if (object === null) return null;
  for (const node of [...ancestry(data, object.hierarchyId)].reverse()) {
    const byPath = lookupRow(s3d, 'hierarchy', { llullNode: pathOf(data, node.id) });
    const row = byPath ?? lookupRow(s3d, 'hierarchy', { llullNode: node.code });
    if (row !== null)
      return {
        node: rowText(row, 'llullNode'),
        nodeCode: node.code,
        path: rowText(row, 's3dSystemPath'),
        permissionGroup: rowText(row, 'permissionGroup'),
      };
  }
  return null;
}
