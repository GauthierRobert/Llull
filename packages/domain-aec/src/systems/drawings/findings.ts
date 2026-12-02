/** Findings of the drawings: out of date (To Do List) and dangling sources (To Do List + integrity check). */

import type { CadDocument } from '@core/model/types';
import { changedObjects } from './commands/state';
import { drawingsOf, getDrawings } from './model';
import { buildCatalog, isMissing, collectDrawing } from './read';
import { sourceName } from './generate';

export interface DrawingFinding {
  readonly code: 'SVC_DRAWING_OUT_OF_DATE' | 'DRW_SOURCE_MISSING';
  readonly drawingId: string;
  readonly message: string;
}

/** One finding per drawing that is out of date or whose volume / query object is gone. @invariant pure; drawings in definition order */
export function drawingFindings(doc: CadDocument): DrawingFinding[] {
  const records = drawingsOf(getDrawings(doc));
  if (doc.units !== 'mm' || records.length === 0) return [];
  const catalog = buildCatalog(doc);
  const found: DrawingFinding[] = [];
  for (const record of records) {
    const read = collectDrawing(doc, record, catalog);
    if (isMissing(read) && read.code === 'DRW_SOURCE_MISSING')
      found.push({ code: 'DRW_SOURCE_MISSING', drawingId: record.id, message: `drawing ${record.name} (${record.id}): ${read.missing}` });
    else if (!isMissing(read) && read.contentHash !== record.contentHash)
      found.push({
        code: 'SVC_DRAWING_OUT_OF_DATE',
        drawingId: record.id,
        message: `drawing ${record.name} (${record.id}, source ${sourceName(doc, record)}) is out of date: ${changedObjects(record.objects, read.stamps).length} object(s) changed since revision ${record.revision}`,
      });
  }
  return found;
}
