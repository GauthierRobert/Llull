/** `delete_drawings`: remove drawing records (also those whose volume or object is gone). */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { findDrawing, getDrawings, withDrawings, type DrawingRecord } from '../model';

/**
 * @affects systems.drawings.drawings[drawingIds] (removed), drawingOrder
 * @invariant all or none; view styles, label rules, volumes and objects are untouched
 * @failure unknown drawing -> DRW_DRAWING_UNKNOWN
 */
export const deleteDrawings = defineCommand({
  name: 'delete_drawings',
  description:
    'Delete drawings by id or name (create_volume_drawings / create_drawings_by_query): the records go, view styles, label rules, volumes and model objects stay. ' +
    'Use it for a drawing whose volume or object is gone (refresh_drawings lists those as sourceMissing). All or none. Returns data.removed = [{ id, name }].',
  params: z.object({ drawingIds: z.array(z.string().min(1)).min(1).max(1000).describe('Drawing ids or names to delete.') }),
  run: (doc, { drawingIds }): CommandResult => {
    const slice = getDrawings(doc);
    const removed: DrawingRecord[] = [];
    for (const reference of drawingIds) {
      const record = findDrawing(slice, reference);
      if (record === undefined)
        return refuseDrawings(doc, 'delete_drawings', 'DRW_DRAWING_UNKNOWN', `no drawing "${reference}"`, [reference], ['drawingIds']);
      if (!removed.includes(record)) removed.push(record);
    }
    const gone = new Set(removed.map((record) => record.id));
    const kept = Object.fromEntries(Object.entries(slice.drawings).filter(([id]) => !gone.has(id)));
    return {
      document: withDrawings(doc, { ...slice, drawings: kept, drawingOrder: slice.drawingOrder.filter((id) => !gone.has(id)) }),
      summary: `Deleted ${removed.length} drawing(s): ${removed.map((record) => `${record.name} (${record.id})`).join(', ')}.`,
      affected: [...gone],
      data: { removed: removed.map((record) => ({ id: record.id, name: record.name })) },
    };
  },
});
