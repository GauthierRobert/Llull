/**
 * SDNF 3.0 writer (plant 11 S3D, TECHNICAL_SPEC §5.7): Packet 00 once first, Packet 10 with the length unit and the member count, then per member
 * the records id / cardinal point / status / class / type / piece mark, section / grade / rotation 0 / mirror X flag / mirror Y 0, orientation vector, start, end,
 * cutbacks, offsets and releases. Free format, strings quoted, no line over 132 characters, no `"` or `#` inside a value.
 * @invariant pure and deterministic; the field order is grade B / C (AVEVA, Tekla, CATIA, kupdf extracts), unconfirmed against the SDNF reference
 */

import { powInt } from '@lib/powInt';
import type { JointFixity } from '@aec/building/types';
import type { S3dModel } from '../model';
import type { SteelMemberView } from './memberView';
import { mappedNames } from './steelNames';

export const SDNF_UNITS = ['millimeters', 'meters', 'inches', 'feet'] as const;
export const SDNF_MAX_LINE = 132;
/** Whitespace-separated values of one Packet 10 member (6 + 5 + 3 + 6 + 2 + 6 + 12). */
export const SDNF_MEMBER_VALUES = 40;

export interface SdnfHeader {
  readonly timestamp: string;
  readonly projectName: string;
  readonly client: string;
  readonly units: 'millimeters' | 'meters';
}

/** A value safe inside quotes: `"`, `#` and control characters become `_`, at most 60 characters. */
export const sdnfValue = (text: string): string =>
  [...text]
    .map((char) => (char === '"' || char === '#' || char.charCodeAt(0) < 32 ? '_' : char))
    .join('')
    .slice(0, 60);

export const sdnfText = (text: string): string => `"${sdnfValue(text)}"`;

const number = (value: number, decimals: number): string => {
  const scale = powInt(10, decimals);
  const text = (Math.round(value * scale) / scale).toString();
  return text === '-0' ? '0' : text;
};

const coords = (values: readonly number[], decimals = 6): string => values.map((value) => number(value, decimals)).join(' ');

const releases = (joint: JointFixity | undefined, beam: boolean): string => (beam && joint !== 'rigid' ? '0 0 0 1 1 1' : '0 0 0 0 0 0');

const typeOf = (role: SteelMemberView['role']): string => (role === 'column' ? 'column' : role === 'brace' ? 'brace' : 'beam');

export function writeSdnf(members: readonly SteelMemberView[], s3d: S3dModel | null, header: SdnfHeader): string {
  const [date = '1970-01-01', time = '00:00:00'] = header.timestamp.split('T');
  const lines: string[] = [
    '00',
    sdnfText('llull SDNF 3.0 export'),
    sdnfText('llull'),
    sdnfText(header.client),
    sdnfText('frame'),
    sdnfText(header.projectName),
    `${sdnfText(date)} ${sdnfText(time)}`,
    '1',
    sdnfText('llull'),
    sdnfText('llull'),
    '0',
    '10',
    `${sdnfText(header.units)} ${members.length}`,
  ];
  members.forEach((member, index) => {
    const mapped = mappedNames(s3d, member);
    const beam = member.role !== 'column';
    lines.push(
      `${index + 1} ${member.cardinalPoint} ${sdnfText('new')} ${sdnfText('rolled')} ${sdnfText(typeOf(member.role))} ${sdnfText(member.mark)}`,
      `${sdnfText(mapped.section)} ${sdnfText(mapped.grade)} 0 ${member.mirror ? 1 : 0} 0`,
      coords(member.orientation, 10),
      `${coords(member.start)} ${coords(member.end)}`,
      '0 0',
      '0 0 0 0 0 0',
      `${releases(member.startJoint, beam)} ${releases(member.endJoint, beam)}`,
    );
  });
  return `${lines.join('\n')}\n`;
}
