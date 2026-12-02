/** Findings of the drawings: out of date and unknown style (To Do List), dangling sources (integrity check; existence only, no hashing). */

import type { CadDocument } from '@core/model/types';
import { changedObjects } from './commands/state';
import { drawingsOf, getDrawings, type DrawingRecord } from './model';
import { buildCatalog, isMissing, collectDrawing } from './read';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../electrical/model';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';
import { getSpaces } from '../spaces/model';
import { volumeOf } from '../spaces/volume';
import { getSupports } from '../supports/model';
import { sourceName } from './generate';

export interface DrawingFinding {
  readonly code: 'SVC_DRAWING_OUT_OF_DATE' | 'DRW_STYLE_UNKNOWN';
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
    if (isMissing(read)) {
      if (read.code === 'DRW_STYLE_UNKNOWN')
        found.push({ code: 'DRW_STYLE_UNKNOWN', drawingId: record.id, message: `drawing ${record.name} (${record.id}): ${read.missing}` });
    } else if (read.contentHash !== record.contentHash)
      found.push({
        code: 'SVC_DRAWING_OUT_OF_DATE',
        drawingId: record.id,
        message: `drawing ${record.name} (${record.id}, source ${sourceName(doc, record)}) is out of date: ${changedObjects(record.objects, read.stamps).length} object(s) changed since revision ${record.revision}`,
      });
  }
  return found;
}

/** Whether the volume or the object a drawing was made for still exists (no hashing, no drawing). */
export function sourceExists(doc: CadDocument, record: DrawingRecord): boolean {
  if (record.source.kind === 'volume') {
    const space = own(getSpaces(doc).spaces, record.source.spaceId);
    return space !== undefined && volumeOf(doc, space) !== null;
  }
  const id = record.source.objectId;
  const supports = getSupports(doc);
  return [
    getBuilding(doc).elements,
    getPiping(doc).runs,
    getHvac(doc).runs,
    getElectrical(doc).runs,
    supports.supports,
    supports.trapezes,
  ].some((table) => own(table as Readonly<Record<string, unknown>>, id) !== undefined);
}

/** Drawings whose source is gone, in definition order. */
export const dangling = (doc: CadDocument): DrawingRecord[] => drawingsOf(getDrawings(doc)).filter((record) => !sourceExists(doc, record));
