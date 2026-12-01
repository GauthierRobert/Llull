/** Fixtures of the steel route tests (SC-S3D-02): the 6 m x 4 m frame, the client maps and a few raw-document edits. */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import type { SteelMemberElement } from '@aec/building/types';
import { apply } from '../../../../helpers/commandAssertions';

const SECTION_CSV = 'llullSection,s3dSection,standard\nIPE300,IPE300,Euro\nIPE400,IPE400,Euro\nHEB200,HEB200,Euro\n';

export const STAMP = '2026-11-30T00:00:00';

/** SC-S3D-02 steps 0-7: four HEA200 columns and two IPE300 beams in mm. */
export function steelFrame(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  const columns: [number, number][] = [
    [0, 0],
    [6000, 0],
    [0, 4000],
    [6000, 4000],
  ];
  for (const [x, y] of columns)
    doc = apply(doc, 'add_steel_member', { profile: 'HEA200', role: 'column', start: [x, y, 0], end: [x, y, 4000] });
  for (const y of [0, 4000])
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', role: 'beam', start: [0, y, 4000], end: [6000, y, 4000] });
  return doc;
}

/** The profile and the three client tables of SC-S3D-02 (steps 8-11): the section map lacks HEA200. */
export function steelProfiled(doc: CadDocument = steelFrame()): CadDocument {
  let next = apply(doc, 'set_s3d_profile', {
    profile: { steel: { routes: ['cis2', 'sdnf'], cardinalPoints: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] } },
  });
  next = apply(next, 'import_s3d_mapping', {
    table: 'section',
    format: 'csv',
    mode: 'apply',
    sourceName: 'sections.csv',
    content: SECTION_CSV,
  });
  next = apply(next, 'import_s3d_mapping', {
    table: 'material',
    format: 'json',
    mode: 'apply',
    rows: [{ llullGrade: 'S355', s3dMaterial: 'Steel - Carbon', s3dGrade: 'S355JR' }],
  });
  return apply(next, 'import_s3d_mapping', {
    table: 'member_type',
    format: 'json',
    mode: 'apply',
    rows: [
      { llullRole: 'column', s3dTypeCategory: 'Column', s3dType: 'Column' },
      { llullRole: 'beam', s3dTypeCategory: 'Beam', s3dType: 'Beam' },
    ],
  });
}

/** Step 14: the HEA200 row merged in. */
export const steelMapped = (): CadDocument =>
  apply(steelProfiled(), 'import_s3d_mapping', {
    table: 'section',
    format: 'json',
    mode: 'apply',
    merge: 'merge',
    rows: [{ llullSection: 'HEA200', s3dSection: 'HEA200', standard: 'Euro' }],
  });

/** The document with one member replaced by `patch` (a raw edit: the commands would refuse such values). */
export function patchMember(doc: CadDocument, id: string, patch: Partial<SteelMemberElement>): CadDocument {
  const building = doc.building;
  const member = building?.elements[id];
  if (building === undefined || member?.category !== 'member') throw new Error(`no member ${id}`);
  return { ...doc, building: { ...building, elements: { ...building.elements, [id]: { ...member, ...patch } } } };
}

export const memberIdsOf = (doc: CadDocument): string[] =>
  Object.values(doc.building?.elements ?? {})
    .filter((element) => element.category === 'member')
    .map((element) => element.id);
