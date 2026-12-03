/** import_piping_catalog mode bulkload (S3P-REF-02): row-level A / M / D flags merged into the catalogue of the same id. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getCatalogModel } from '@aec/plant/catalog/store';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { rteJson } from '../piping/rteFixtures';

type File = { families: Array<{ id: string; sizes: Array<Record<string, unknown>> }> } & Record<string, unknown>;
const base = (): File => rteJson<File>('catalog_stub_cs150.json');
const sizeCount = (doc: ReturnType<typeof createEmptyDocument>): number =>
  Object.values(getCatalogModel(doc).catalogs)[0]?.families.reduce((total, family) => total + family.sizes.length, 0) ?? 0;

describe('catalogue bulkload flags', () => {
  const loaded = apply(createEmptyDocument(), 'import_piping_catalog', { catalog: base() });
  const start = sizeCount(loaded);
  const first = (file: File): Record<string, unknown> => file.families[0]?.sizes[0] as Record<string, unknown>;

  it('A adds a size, M replaces one, D deletes one, no flag adds or replaces', () => {
    const file = base();
    const sizes = file.families[0]?.sizes as Array<Record<string, unknown>>;
    const [a, m, d] = [
      { ...first(base()), nps: 40, flag: 'A' },
      { ...first(base()), centreToEnd: 77, flag: 'M' },
      { ...(sizes[1] as object), flag: 'D' },
    ];
    file.families = [{ ...(file.families[0] as File['families'][number]), sizes: [a, m, d] }];
    const result = ok(loaded, 'import_piping_catalog', { catalog: file, mode: 'bulkload' });
    expect(result.data).toMatchObject({ bulkload: { added: 1, modified: 1, deleted: 1 } });
    expect(sizeCount(result.document)).toBe(start);
  });

  it('keeps the other families and sizes, and a file without flags merges by upsert', () => {
    const file = base();
    file.families = [{ ...(file.families[0] as File['families'][number]), sizes: [{ ...first(base()), nps: 41 }] }];
    const result = ok(loaded, 'import_piping_catalog', { catalog: file, mode: 'bulkload' });
    expect(sizeCount(result.document)).toBe(start + 1);
  });

  it('refuses A on an existing size, M or D on a missing one and a flag that is not A / M / D, naming the sizes', () => {
    const file = base();
    file.families = [
      {
        ...(file.families[0] as File['families'][number]),
        sizes: [
          { ...first(base()), flag: 'A' },
          { ...first(base()), nps: 99, flag: 'M' },
          { ...first(base()), nps: 98, flag: 'D' },
          { ...first(base()), nps: 97, flag: 'Q' },
        ],
      },
    ];
    const refused = expectRefusal(loaded, 'import_piping_catalog', { catalog: file, mode: 'bulkload' }, 'PSC_CATALOG_ROW_REJECTED');
    expect(refused.error?.paths).toEqual([
      'families[0].sizes[0]',
      'families[0].sizes[1]',
      'families[0].sizes[2]',
      'families[0].sizes[3].flag',
    ]);
  });

  it('creates the catalogue and its families from a flagless or A-flagged file, refuses M on a catalogue that is not there, is pure', () => {
    const empty = createEmptyDocument();
    expect(sizeCount(ok(empty, 'import_piping_catalog', { catalog: base(), mode: 'bulkload' }).document)).toBe(start);
    const file = base();
    file.families = [{ ...(file.families[0] as File['families'][number]), sizes: [{ ...first(base()), flag: 'M' }] }];
    expectRefusal(empty, 'import_piping_catalog', { catalog: file, mode: 'bulkload' }, 'PSC_CATALOG_ROW_REJECTED');
    const before = JSON.stringify(loaded);
    execute(loaded, 'import_piping_catalog', { catalog: base(), mode: 'bulkload' });
    expect(JSON.stringify(loaded)).toBe(before);
    expect(execute(loaded, 'import_piping_catalog', { catalog: { families: 3 }, mode: 'bulkload' }).rejected).toBe(true);
  });
});
