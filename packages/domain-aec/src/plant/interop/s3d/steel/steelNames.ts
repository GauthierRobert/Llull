/**
 * Mapped target names of a steel member (plant 11 S3D, S3D-STL-01..03): the `section`, `material` and `member_type` table rows, or the llull
 * names when a row is missing (such a member is an error finding, only a forced export writes it).
 */

import { powInt } from '@lib/powInt';
import type { S3dModel } from '../model';
import { lookupRow, rowText } from '../view';
import type { SteelMemberView } from './memberView';

export interface MappedNames {
  readonly section: string;
  readonly material: string;
  readonly grade: string;
  readonly typeCategory: string;
  readonly type: string;
}

export function mappedNames(s3d: S3dModel | null, member: SteelMemberView): MappedNames {
  const section = lookupRow(s3d, 'section', { llullSection: member.section });
  const material = lookupRow(s3d, 'material', { llullGrade: member.grade });
  const type = lookupRow(s3d, 'member_type', { llullRole: member.role });
  return {
    section: rowText(section, 's3dSection') || member.section,
    material: rowText(material, 's3dMaterial'),
    grade: rowText(material, 's3dGrade') || member.grade,
    typeCategory: rowText(type, 's3dTypeCategory'),
    type: rowText(type, 's3dType') || member.role,
  };
}

/** A real in fixed notation without trailing zeros, always with a decimal point (Part 21 REAL); -0 is 0. */
export function realText(value: number, decimals: number): string {
  const scale = powInt(10, decimals);
  const fixed = (Math.round(value * scale) / scale).toFixed(decimals);
  const text = fixed.includes('.') ? fixed.replace(/0+$/, '') : `${fixed}.`;
  return text === '-0.' ? '0.' : text;
}
