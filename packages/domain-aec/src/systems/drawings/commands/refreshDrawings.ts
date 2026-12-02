/** `refresh_drawings` (FR-S3P-37): which drawings are out of date, by content hash only. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { buildCatalog } from '../read';
import { selectDrawings } from './selectDrawings';
import { sourceOf, stateOf } from './state';
import { unitsRefusal } from './shared';

/**
 * @invariant pure query; compares the stored content hash with the hash of what the view style reads now (no svg is drawn); an object outside the window of a drawing never makes it out of date
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; unknown drawing -> DRW_DRAWING_UNKNOWN; a drawing whose volume / object is gone is listed under sourceMissing (DRW_SOURCE_MISSING)
 */
export const refreshDrawings = defineCommand({
  name: 'refresh_drawings',
  description:
    'Check which drawings are out of date: recompute the content hash of what each drawing reads (the objects of its volume or query window as its view style draws them, their labelled properties, grids, key plan, tables) and compare it with the stored one. Nothing is drawn or changed. ' +
    'drawingIds (ids or names) limits the check (default every drawing). data = { checked, upToDate, outOfDate: [{ id, name, volume, changedObjects }], sourceMissing: [{ id, name, reason }], drawings: [{ id, name, state current | out_of_date | source_missing, revision }] }. ' +
    'Run update_drawings to regenerate the out-of-date ones.',
  annotations: { readOnly: true },
  params: z.object({ drawingIds: z.array(z.string().min(1)).describe('Drawing ids or names to check (default all).').optional() }),
  run: (doc, { drawingIds }): CommandResult => {
    const refused = unitsRefusal(doc, 'refresh_drawings');
    if (refused !== null) return refused;
    const selected = selectDrawings(doc, drawingIds);
    if ('unknown' in selected)
      return refuseDrawings(
        doc,
        'refresh_drawings',
        'DRW_DRAWING_UNKNOWN',
        `no drawing "${selected.unknown}"`,
        [selected.unknown],
        ['drawingIds'],
      );
    const catalog = buildCatalog(doc);
    const outOfDate: Record<string, unknown>[] = [];
    const sourceMissing: Record<string, unknown>[] = [];
    const rows = selected.drawings.map((record) => {
      const state = stateOf(doc, record, catalog);
      if (state.state === 'out_of_date')
        outOfDate.push({ id: record.id, name: record.name, volume: sourceOf(doc, record), changedObjects: state.changed });
      if (state.state === 'source_missing')
        sourceMissing.push({ id: record.id, name: record.name, code: 'DRW_SOURCE_MISSING', reason: state.missing.missing });
      return { id: record.id, name: record.name, state: state.state, revision: record.revision };
    });
    const upToDate = rows.filter((row) => row.state === 'current').length;
    return {
      document: doc,
      summary:
        `refresh_drawings: ${rows.length} drawing(s) checked, ${upToDate} up to date, ${outOfDate.length} out of date${outOfDate.length === 0 ? '' : ` (${outOfDate.map((row) => String(row['name'])).join(', ')})`}` +
        `${sourceMissing.length === 0 ? '' : `, ${sourceMissing.length} with a missing source`}.`,
      affected: [],
      data: { checked: rows.length, upToDate, outOfDate, sourceMissing, drawings: rows },
    };
  },
});
