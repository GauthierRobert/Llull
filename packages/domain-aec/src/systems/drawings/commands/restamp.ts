/** Editing the layout of drawings that are up to date (key plan, border, paper): the record is changed and regenerated in place; revision and clouds stay. */

import type { HiddenLinePort } from '@core/geometry/drawingTracePort';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { refuseDrawings } from '../codes';
import { generate, stamp } from '../generate';
import { getDrawings, withDrawings, type DrawingRecord } from '../model';
import type { DrawingCatalog } from '../read';
import { isMissing } from '../read';
import { stateOf } from './state';

/** The refusal when a drawing is out of date or its source is gone (edit only current drawings, so an edit never hides a model change), else null. */
export function currentRefusal(
  doc: CadDocument,
  command: string,
  records: readonly DrawingRecord[],
  catalog: DrawingCatalog,
): CommandResult | null {
  for (const record of records) {
    const state = stateOf(doc, record, catalog);
    if (state.state === 'source_missing')
      return refuseDrawings(doc, command, state.missing.code, `${record.name}: ${state.missing.missing}`, [record.id]);
    if (state.state === 'out_of_date')
      return refuseDrawings(
        doc,
        command,
        'DRW_DRAWING_OUT_OF_DATE',
        `${record.name} is out of date (${state.changed.length} changed object(s))`,
        [record.id],
      );
  }
  return null;
}

/** `edits` of each record applied and regenerated; null when a record cannot be generated. */
export function restamped(
  doc: CadDocument,
  edits: ReadonlyArray<readonly [DrawingRecord, DrawingRecord]>,
  catalog: DrawingCatalog,
  port?: HiddenLinePort | null,
): CadDocument | null {
  const slice = getDrawings(doc);
  const drawings = { ...slice.drawings };
  for (const [, next] of edits) {
    const generated = generate(doc, next, catalog, port);
    if (isMissing(generated)) return null;
    drawings[next.id] = stamp(next, generated);
  }
  return withDrawings(doc, { ...slice, drawings });
}
