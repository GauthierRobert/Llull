/** The To Do List of a mid-size plant with drawings is byte-identical to the output recorded before the shared per-document catalogues (PERF1 plant.scale.todo_list_drawings). */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { scalePlantWithDrawings } from '../../../server/tests/perf/plantScaleFixture';

const SNAPSHOT = new URL('./todoListMidPlant.snap.json', import.meta.url);

describe('todo_list on a mid-size plant with drawings', () => {
  it('returns the recorded rows, summary and order', () => {
    const doc = deserializeDocument(serializeDocument(scalePlantWithDrawings(3000)));
    const result = execute(doc, 'todo_list', {});
    expect(result.rejected, result.summary).toBeUndefined();
    const total = (result.data as { total: number }).total;
    const actual = { summary: result.summary, hash: createHash('sha256').update(JSON.stringify(result.data)).digest('hex'), total };
    if (!existsSync(SNAPSHOT) || process.env['UPDATE_TODO_SNAPSHOT'] === '1')
      writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 1)}\n`);
    expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(readFileSync(SNAPSHOT, 'utf8')));
  });
});
