/** Hostile-input table: the CIS/2 design-model and SDNF readers behind the S3D steel self-check (plant 11 S3D). */
import { readCis2 } from '@aec/plant/interop/s3d/steel/cis2Read';
import { writeCis2 } from '@aec/plant/interop/s3d/steel/cis2Write';
import { readSdnf } from '@aec/plant/interop/s3d/steel/sdnfRead';
import { writeSdnf } from '@aec/plant/interop/s3d/steel/sdnfWrite';
import type { SteelMemberView } from '@aec/plant/interop/s3d/steel/memberView';
import { asText, type HostileReader } from './types';

const member = (index: number): SteelMemberView => ({
  id: `member-${index}`,
  mark: `SB${index}`,
  role: 'beam',
  section: 'IPE300',
  grade: 'S355',
  profileKnown: true,
  start: [index, 0, 0],
  end: [index, 0, 3000],
  axis: [0, 0, 1],
  orientation: [0, -1, 0],
  depth: [1, 0, 0],
  lengthMm: 3000,
  determinant: 1,
  cardinalPoint: 5,
  mirror: false,
  guid: `guid${index}`,
  startJoint: undefined,
  endJoint: undefined,
});

const members = (records: number): SteelMemberView[] => Array.from({ length: records }, (_, k) => member(k));

export const STEEL_S3D_READERS: readonly HostileReader[] = [
  {
    name: 'plant S3D steel: readCis2 (CIS/2 design model)',
    covers: ['domain-aec/src/plant/interop/s3d/steel/cis2Read.ts:readCis2'],
    input: 'text',
    build: (records) =>
      writeCis2(members(records), null, { fileName: 'a.stp', timestamp: '1970-01-01T00:00:00', projectName: 'p', lengthUnit: 'mm' }),
    read: (input) => readCis2(asText(input)),
    accepts: (result) => (result as ReturnType<typeof readCis2>).members.length === 3,
    extra: [
      {
        name: 'a member with 100000 dangling references',
        input: () => `ISO-10303-21;\nDATA;\n#1=X(${'#9,'.repeat(100_000)}#9);\nENDSEC;\n`,
      },
    ],
  },
  {
    name: 'plant S3D steel: readSdnf (SDNF 3.0)',
    covers: ['domain-aec/src/plant/interop/s3d/steel/sdnfRead.ts:readSdnf'],
    input: 'text',
    build: (records) =>
      writeSdnf(members(records), null, { timestamp: '1970-01-01T00:00:00', projectName: 'p', client: 'c', units: 'millimeters' }),
    read: (input) => readSdnf(asText(input)),
    accepts: (result) => (result as ReturnType<typeof readSdnf>).members.length === 3,
    extra: [{ name: 'one line of 1 MB quotes', input: () => `10\n${'"'.repeat(1_000_000)}\n` }],
  },
];
