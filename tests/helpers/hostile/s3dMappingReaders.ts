/** Hostile-input table: the S3D mapping import (plant 11 S3D): CSV text and xlsx bytes through `import_s3d_mapping` and `readRows`. */
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { uint8ArrayToBase64 } from '@lib/base64';
import { readRows } from '@aec/plant/interop/s3d/mapping/rowsSource';
import { asBytes, asText, repeated, type HostileInput, type HostileReader } from './types';

const emptyDoc = createEmptyDocument();
const csvBuild = (records: number): string => repeated('llullSpec,s3dSpec\n', (index) => `CS${index},1C${index}\n`, '', records);

/** A document already holding the file's rows (profile + apply), then the same file merged over it: the merge must stay linear in the row count. */
const mergeOverExisting = (input: HostileInput): unknown => {
  const content = asText(input);
  const profiled = execute(emptyDoc, 'set_s3d_profile', {}).document;
  const applied = execute(profiled, 'import_s3d_mapping', { table: 'spec', format: 'csv', content, mode: 'apply' }).document;
  return execute(applied, 'import_s3d_mapping', { table: 'spec', format: 'csv', content, mode: 'apply', merge: 'merge' });
};

export const S3D_MAPPING_READERS: readonly HostileReader[] = [
  {
    name: 'plant S3D mapping: import_s3d_mapping (execute, CSV text)',
    covers: ['import_s3d_mapping'],
    input: 'text',
    build: csvBuild,
    read: (input) => execute(emptyDoc, 'import_s3d_mapping', { table: 'spec', format: 'csv', content: asText(input) }),
    accepts: (result) => (result as { summary: string }).summary.startsWith('import_s3d_mapping spec: 3 row(s) accepted'),
    extra: [
      { name: 'a quoted field that never closes', input: () => `llullSpec,s3dSpec\n"${'a'.repeat(100_000)}` },
      { name: '50000 columns in the header', input: () => `${Array.from({ length: 50_000 }, (_, k) => `c${k}`).join(',')}\n1\n` },
    ],
    budgetMs: 15_000,
    maxRecords: 1 << 15,
  },
  {
    name: 'plant S3D mapping: import_s3d_mapping (merge over a table of the same size)',
    covers: ['import_s3d_mapping'],
    input: 'text',
    build: csvBuild,
    read: mergeOverExisting,
    accepts: (result) => (result as { summary: string }).summary.startsWith('import_s3d_mapping spec: 3 row(s) accepted'),
    budgetMs: 15_000,
    maxRecords: 1 << 15,
  },
  {
    name: 'plant S3D mapping: readRows (xlsx or CSV rows)',
    covers: ['domain-aec/src/plant/interop/s3d/mapping/rowsSource.ts:readRows'],
    input: 'bytes',
    build: (records) => asBytes(csvBuild(records)),
    read: (input) => readRows({ format: 'xlsx', base64: uint8ArrayToBase64(asBytes(input)) }),
    accepts: (result) => (result as { ok: boolean }).ok,
    maxRecords: 1 << 15,
  },
];
