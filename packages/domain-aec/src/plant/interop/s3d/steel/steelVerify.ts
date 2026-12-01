/**
 * L4 self-check of the written steel files (plant 11 S3D, TECHNICAL_SPEC §5.12): re-parses the text with the independent reader and compares
 * members, names, GUIDs, cardinal points and coordinates with the view the writer used.
 * @invariant pure; never throws; the result feeds S3D-GEN-12 / 13 through `WrittenFile.selfCheck`
 */

import type { Vec3 } from '@core/model/types';
import type { S3dModel } from '../model';
import type { WrittenSelfCheck } from '../rules/types';
import type { SteelMemberView } from './memberView';
import { sdnfValue } from './sdnfWrite';
import { mappedNames } from './steelNames';
import { cachedCis2, cachedSdnf } from './steelParse';

const near = (a: Vec3, b: Vec3, tolerance: number): boolean =>
  a.every((value, axis) => Math.abs(value - (b[axis] ?? Number.NaN)) <= tolerance);

export function verifyCis2(
  text: string,
  members: readonly SteelMemberView[],
  s3d: S3dModel | null,
  rewrite: () => string,
): WrittenSelfCheck {
  const read = cachedCis2(text);
  const mismatches: string[] = [];
  if (read.members.length !== members.length) mismatches.push(`member count ${read.members.length}, expected ${members.length}`);
  const byId = new Map(read.members.map((entry) => [entry.id, entry]));
  for (const member of members) {
    const found = byId.get(member.id);
    const mapped = mappedNames(s3d, member);
    if (found === undefined) mismatches.push(`member ${member.id} is missing`);
    else if (found.section !== mapped.section || found.grade !== mapped.grade)
      mismatches.push(`member ${member.id} section / grade differ`);
    else if (found.guid !== member.guid || found.mark !== member.mark || found.cardinalPoint !== member.cardinalPoint)
      mismatches.push(`member ${member.id} GUID, mark or cardinal point differ`);
    else if (
      !near(found.start, member.start, 1e-6) ||
      !near(found.end, member.end, 1e-6) ||
      !near(found.orientation, member.orientation, 1e-9)
    )
      mismatches.push(`member ${member.id} coordinates or orientation differ`);
  }
  return { parseError: read.errors[0] ?? (read.schema === '' ? 'no FILE_SCHEMA' : null), mismatches, stable: rewrite() === text };
}

export function verifySdnf(
  text: string,
  members: readonly SteelMemberView[],
  s3d: S3dModel | null,
  rewrite: () => string,
): WrittenSelfCheck {
  const read = cachedSdnf(text);
  const mismatches: string[] = [];
  if (read.members.length !== members.length) mismatches.push(`member count ${read.members.length}, expected ${members.length}`);
  members.forEach((member, index) => {
    const found = read.members[index];
    const mapped = mappedNames(s3d, member);
    if (found === undefined) mismatches.push(`record ${index + 1} is missing`);
    else if (
      found.section !== sdnfValue(mapped.section) ||
      found.grade !== sdnfValue(mapped.grade) ||
      found.mark !== sdnfValue(member.mark)
    )
      mismatches.push(`record ${index + 1} section, grade or mark differ`);
    else if (found.rotation !== 0 || found.cardinalPoint !== member.cardinalPoint)
      mismatches.push(`record ${index + 1} rotation or cardinal point differ`);
    else if (
      !near(found.start, member.start, 1e-6) ||
      !near(found.end, member.end, 1e-6) ||
      !near(found.orientation, member.orientation, 1e-9)
    )
      mismatches.push(`record ${index + 1} coordinates or orientation differ`);
  });
  return { parseError: read.packets.length === 0 ? 'no packet found' : null, mismatches, stable: rewrite() === text };
}
