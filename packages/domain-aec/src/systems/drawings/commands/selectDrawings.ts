/** Resolving the `drawingIds` of the refresh / update / template commands. */

import type { CadDocument } from '@core/model/types';
import { findSpace, getSpaces } from '../../spaces/model';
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

/** Drawings made for one of `volumes` (space ids or names) and / or with one of `viewStyles`; both absent keeps all. Unknown volume names match nothing. */
export function filterDrawings(
  doc: CadDocument,
  records: readonly DrawingRecord[],
  volumes: readonly string[] | undefined,
  viewStyles: readonly string[] | undefined,
): DrawingRecord[] {
  const spaces = getSpaces(doc);
  const ids = new Set((volumes ?? []).flatMap((reference) => findSpace(spaces, reference)?.id ?? []));
  return records.filter(
    (record) =>
      (volumes === undefined || (record.source.kind === 'volume' && ids.has(record.source.spaceId))) &&
      (viewStyles === undefined || viewStyles.includes(record.viewStyle)),
  );
}
