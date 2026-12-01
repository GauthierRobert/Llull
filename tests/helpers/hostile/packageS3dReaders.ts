/** Hostile-input table: the previous-manifest reader of the S3D package change set (plant 11 S3D). */
import { parsePreviousManifest } from '@aec/plant/interop/s3d/package/changeSet';
import { asText, repeated, type HostileReader } from './types';

export const PACKAGE_S3D_READERS: readonly HostileReader[] = [
  {
    name: 'plant S3D package: parsePreviousManifest (manifest.json of an earlier package)',
    covers: ['domain-aec/src/plant/interop/s3d/package/changeSet.ts:parsePreviousManifest'],
    input: 'text',
    build: (records) =>
      repeated(
        '{"format":"llull-s3d-package/1","timestamp":"1970-01-01T00:00:00","objects":[',
        (index) => `${index === 0 ? '' : ','}{"key":"equipment/P-${index}","sha256":"${'a'.repeat(64)}"}`,
        ']}',
        records,
      ),
    nest: (depth) => `{"format":"llull-s3d-package/1","objects":[],"x":${'['.repeat(depth)}${']'.repeat(depth)}}`,
    read: (input) => parsePreviousManifest(asText(input)),
    accepts: (result) => (result as ReturnType<typeof parsePreviousManifest>).ok === true,
    extra: [
      { name: 'a manifest text over the 16 MB bound (refused, not parsed)', input: () => ' '.repeat(16 * 1024 * 1024 + 1) },
      {
        name: 'an object key over 1024 characters',
        input: () => `{"format":"llull-s3d-package/1","objects":[{"key":"${'k'.repeat(5000)}","sha256":"a"}]}`,
      },
    ],
    maxRecords: 1 << 17,
  },
];
