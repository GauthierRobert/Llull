/** Resolving the `drawingIds` of the refresh / update / template commands. */

import type { CadDocument } from '@core/model/types';
import { findDrawing, drawingsOf, getDrawings, type DrawingRecord } from '../model';

/** The named drawings (ids or names, deduplicated, in the order given), all drawings when none are named, or the first unknown reference. */
export function selectDrawings(
  doc: CadDocument,
  references: readonly string[] | undefined,
): { drawings: DrawingRecord[] } | { unknown: string } {
  const slice = getDrawings(doc);
  if (references === undefined) return { drawings: drawingsOf(slice) };
  const drawings: DrawingRecord[] = [];
  for (const reference of references) {
    const found = findDrawing(slice, reference);
    if (found === undefined) return { unknown: reference };
    if (!drawings.includes(found)) drawings.push(found);
  }
  return { drawings };
}
