/**
 * CIS/2 LPM6 design-model writer (plant 11 S3D, TECHNICAL_SPEC §5.6): ISO 10303-21 text, `FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'))`, one design part
 * and one linear structural member per steel member with mapped section / grade / type names, plant coordinates, the orientation vector, cardinal
 * point 5 and a GUID seeded `cis2:<memberId>`.
 * @invariant pure and deterministic: members are numbered in their given (natural id) order, sections and materials sorted by name; the CIS/2
 *   entity chain is grade C (validation/data/cis2_design_skeleton.stp), unconfirmed against the LPM6 EXPRESS schema (OQ-S3D-04)
 */

import { encodeStepString } from '@lib/step21/encode';
import type { S3dModel } from '../model';
import type { SteelMemberView } from './memberView';
import { mappedNames, realText } from './steelNames';

export const CIS2_SCHEMA = 'STRUCTURAL_FRAME_SCHEMA';
export const CIS2_DESCRIPTION = 'CIS/2 LPM6 design model';

export interface Cis2Header {
  readonly fileName: string;
  /** ISO 8601 header timestamp. */
  readonly timestamp: string;
  readonly projectName: string;
  readonly lengthUnit: 'mm' | 'm';
}

const str = (text: string): string => `'${encodeStepString(text)}'`;
const real = (value: number): string => realText(value, 6);
const unit = (value: number): string => realText(value, 10);
const point = (values: readonly number[]): string => `(${values.map(real).join(',')})`;
const direction = (values: readonly number[]): string => `(${values.map(unit).join(',')})`;

export function writeCis2(members: readonly SteelMemberView[], s3d: S3dModel | null, header: Cis2Header): string {
  const body: string[] = [];
  const add = (text: string): string => {
    body.push(`#${body.length + 1}=${text};`);
    return `#${body.length}`;
  };
  add('LENGTH_UNIT()');
  add(header.lengthUnit === 'mm' ? 'SI_UNIT(.MILLI.,.METRE.)' : 'SI_UNIT($,.METRE.)');
  add('PLANE_ANGLE_UNIT()');
  add('SI_UNIT($,.RADIAN.)');
  add(`MANAGED_APPLICATION_INSTALLATION('llull','plant 11 S3D CIS/2 design export')`);
  add(`PROJECT(${str(header.projectName)},$,$)`);
  add(`STRUCTURE('frame',$,$)`);
  const names = new Map(members.map((member) => [member.id, mappedNames(s3d, member)]));
  const sections = new Map<string, string>();
  for (const name of [...new Set([...names.values()].map((entry) => entry.section))].sort())
    sections.set(name, add(`SECTION_PROFILE($,${str(name)},$,$,$)`));
  const materials = new Map<string, string>();
  const materialKeys = new Map([...names.values()].map((entry) => [`${entry.grade}\u0000${entry.material}`, entry]));
  for (const key of [...materialKeys.keys()].sort()) {
    const entry = materialKeys.get(key);
    if (entry !== undefined)
      materials.set(key, add(`MATERIAL($,${str(entry.grade)},${entry.material === '' ? '$' : str(entry.material)})`));
  }
  for (const member of members) {
    const mapped = names.get(member.id);
    if (mapped === undefined) continue;
    const start = add(`CARTESIAN_POINT('start',${point(member.start)})`);
    const end = add(`CARTESIAN_POINT('end',${point(member.end)})`);
    const axis = add(`DIRECTION('axis',${direction(member.axis)})`);
    const orientation = add(`DIRECTION('orientation',${direction(member.orientation)})`);
    const frame = add(`AXIS2_PLACEMENT_3D('member frame',${start},${axis},${orientation})`);
    const part = add(
      `DESIGN_PART($,${str(member.id)},${str(member.mark)},${sections.get(mapped.section) ?? '$'},${materials.get(`${mapped.grade}\u0000${mapped.material}`) ?? '$'})`,
    );
    const linear = add(
      `ASSEMBLY_DESIGN_STRUCTURAL_MEMBER_LINEAR(${part},${str(member.id)},${str(mapped.type)},${member.cardinalPoint},${frame},${end})`,
    );
    add(`GLOBAL_UNIQUE_ID(${linear},${str(member.guid)})`);
  }
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION((${str(CIS2_DESCRIPTION)}),'2;1');`,
    `FILE_NAME(${str(header.fileName)},${str(header.timestamp)},(''),(''),'llull','llull','');`,
    `FILE_SCHEMA(('${CIS2_SCHEMA}'));`,
    'ENDSEC;',
    'DATA;',
    ...body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}
