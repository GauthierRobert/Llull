/** The part-by-part impact of a spec revision (S3P-MDL-05): changed, added and disappearing parts, paired by part id. */

import { describe, expect, it } from 'vitest';
import type { RoutedPart } from '@aec/plant/types';
import { partChanges } from '@aec/plant/piping/lineSpecImpact';

const part = (id: string, over: Partial<RoutedPart> = {}): RoutedPart => ({
  id,
  runId: 'run-1',
  kind: 'pipe',
  catalogueKey: 'CS150/P-BW/4',
  typeKey: 'pipe',
  dn: 100,
  ports: [],
  unverified: false,
  dims: { outsideDiameter: 114.3, wall: 6.02 },
  ...over,
});

describe('partChanges', () => {
  it('reports nothing for identical derivations', () => {
    expect(partChanges([part('run-1/pipe-1')], [part('run-1/pipe-1')])).toEqual([]);
  });

  it('names what changed: size, type, rating, wall, outside diameter, and a row change with the same values', () => {
    const rated = (rating: string): RoutedPart['ports'] => [{ position: [0, 0, 0], direction: [1, 0, 0], dn: 100, endType: 'FL', rating }];
    const changes = partChanges(
      [
        part('a'),
        part('b'),
        part('c', { ports: rated('CL150') }),
        part('d', { dims: { outsideDiameter: 114.3, wall: 6.02 } }),
        part('e'),
        part('f', { dn2: 50 }),
      ],
      [
        part('a', { dn: 150 }),
        part('b', { typeKey: 'pipeBend' }),
        part('c', { ports: rated('CL300') }),
        part('d', { dims: { outsideDiameter: 120, wall: 8.56 } }),
        part('e', { catalogueKey: 'CS150X/P-BW/4' }),
        part('f', { dn2: 80 }),
      ],
    );
    expect(changes.map((change) => [change.partId, ...change.changes])).toEqual([
      ['a', 'size'],
      ['b', 'type'],
      ['c', 'rating'],
      ['d', 'outsideDiameter', 'wall'],
      ['e', 'row'],
      ['f', 'size'],
    ]);
  });

  it('lists a part that appears and a part that disappears', () => {
    const changes = partChanges([part('keep'), part('gone', { kind: 'flange' })], [part('keep'), part('new', { kind: 'gasket' })]);
    expect(changes).toMatchObject([
      { partId: 'new', kind: 'gasket', changes: ['added'], before: null },
      { partId: 'gone', kind: 'flange', changes: ['removed'], after: null },
    ]);
    expect(changes[0]?.after?.catalogueKey).toBe('CS150/P-BW/4');
    expect(changes[1]?.before?.dn).toBe(100);
  });
});
