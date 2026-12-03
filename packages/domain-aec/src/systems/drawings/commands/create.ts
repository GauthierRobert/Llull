/** Shared body of the two creation commands: validate the style and views, then generate, stamp and store one record per source. */

import { proposeTag } from '../../naming/rules';
import type { CommandResult } from '@core/commands/types';
import type { HiddenLinePort } from '@core/geometry/drawingTracePort';
import type { PaperSize } from '@core/model/sheet';
import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { refuseDrawings } from '../codes';
import { generate, stamp } from '../generate';
import {
  getDrawings,
  viewLabel,
  withDrawings,
  type Border,
  type DrawingRecord,
  type DrawingSource,
  type Report,
  type ViewSpec,
} from '../model';
import { buildCatalog, isMissing, type DrawingCatalog } from '../read';
import { resolveStyle } from '../styles';
import { drawingRow } from './shared';

export interface CreateParams {
  readonly viewStyle: string;
  readonly views: readonly ViewSpec[] | undefined;
  readonly paper: PaperSize;
  readonly scale: number | undefined;
  readonly border: Border;
  readonly reports: readonly Report[];
  readonly margin: number;
}

export interface NewDrawing {
  readonly source: DrawingSource;
  /** Name stem; the views are appended. */
  readonly base: string;
}

/** Creates one drawing per entry of `items` (all or none): ids `drawing-<step>.<k>`, hashes stamped, no revision cloud yet. */
export function createDrawings(
  doc: CadDocument,
  command: string,
  items: readonly NewDrawing[],
  params: CreateParams,
  catalog?: DrawingCatalog,
  port?: HiddenLinePort | null,
): CommandResult {
  const slice = getDrawings(doc);
  const style = resolveStyle(slice, params.viewStyle);
  if (style === undefined)
    return refuseDrawings(doc, command, 'DRW_STYLE_UNKNOWN', `no view style "${params.viewStyle}"`, [params.viewStyle], ['viewStyle']);
  const views = params.views ?? style.defaultViews ?? [{ view: 'plan' } satisfies ViewSpec];
  const suffix = views.map(viewLabel).join(' + ');
  const taken = new Set(Object.values(slice.drawings).map((drawing) => drawing.name));
  const built = catalog ?? buildCatalog(doc);
  const records: DrawingRecord[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const item of items) {
    const proposal = proposeTag(doc, 'drawing', {}, [...taken]);
    const name = proposal?.ok === true ? proposal.tag : `${item.base} ${suffix}`;
    if (taken.has(name)) return refuseDrawings(doc, command, 'DRW_DRAWING_EXISTS', `a drawing "${name}" exists`, [name]);
    taken.add(name);
    const blank: DrawingRecord = {
      id: nextId('drawing'),
      name,
      source: item.source,
      viewStyle: params.viewStyle,
      views,
      paper: params.paper,
      ...(params.scale === undefined ? {} : { scale: params.scale }),
      border: params.border,
      reports: [...new Set(params.reports)],
      margin: params.margin,
      contentHash: '',
      svgHash: '',
      revision: 0,
      clouds: [],
      objects: {},
    };
    const generated = generate(doc, blank, built, port);
    if (isMissing(generated)) return refuseDrawings(doc, command, generated.code, generated.missing, [item.base]);
    const record = stamp(blank, generated);
    records.push(record);
    rows.push(drawingRow(doc, record, generated));
  }
  const next = withDrawings(doc, {
    ...slice,
    drawings: { ...slice.drawings, ...Object.fromEntries(records.map((record) => [record.id, record])) },
    drawingOrder: [...slice.drawingOrder, ...records.map((record) => record.id)],
  });
  const overflow = rows.filter((row) => row['fits'] === false).length;
  return {
    document: next,
    summary:
      `${command}: ${records.length} drawing(s) with style ${params.viewStyle} (${suffix}) on ${params.paper}: ${records.map((record) => `${record.name} (${record.id})`).join(', ')}` +
      `${overflow === 0 ? '' : `; DRW_OVERFLOW: ${overflow} drawing(s) larger than the sheet at the given scale`}.`,
    affected: records.map((record) => record.id),
    data: { drawings: rows },
  };
}
