/** `legacyLines` is memoised per building (elements object + elementOrder identity): an edit or a reorder must never return a stale grouping. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { legacyLines } from '@aec/plant/fabrication/legacyNetwork';

const ROUTE_A = [
  [0, 0, 3000],
  [6000, 0, 3000],
];
const ROUTE_B = [
  [0, 2000, 3000],
  [6000, 2000, 3000],
];

function twoLines(): CadDocument {
  const first = execute(createEmptyDocument(), 'add_pipe_run', { points: ROUTE_A, line: 'L-1', dn: 100 }).document;
  return execute(first, 'add_pipe_run', { points: ROUTE_B, line: 'L-2', dn: 100 }).document;
}

const grouping = (doc: CadDocument): Record<string, string[]> =>
  Object.fromEntries([...legacyLines(doc)].map(([line, pipes]) => [line, pipes.map((pipe) => pipe.id)]));

describe('legacyLines memo', () => {
  it('re-groups after a pipe changes line', () => {
    const doc = twoLines();
    expect(grouping(doc)).toEqual({ 'L-1': ['pipe-1'], 'L-2': ['pipe-2'] });
    const renumbered = execute(doc, 'set_pipe_line_number', { pipes: [{ pipeId: 'pipe-2', line: 'L-1' }] }).document;
    expect(grouping(renumbered)).toEqual({ 'L-1': ['pipe-1', 'pipe-2'] });
    expect(grouping(doc)).toEqual({ 'L-1': ['pipe-1'], 'L-2': ['pipe-2'] });
  });

  it('follows a new element order on the same elements object', () => {
    const doc = twoLines();
    expect([...legacyLines(doc).keys()]).toEqual(['L-1', 'L-2']);
    const building = doc.building;
    if (building === undefined) throw new Error('no building');
    const reordered: CadDocument = { ...doc, building: { ...building, elementOrder: [...building.elementOrder].reverse() } };
    expect([...legacyLines(reordered).keys()]).toEqual(['L-2', 'L-1']);
  });
});
