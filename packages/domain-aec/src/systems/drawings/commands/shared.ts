/** Helpers of the drawing commands: view normalisation, source summaries, the mm check. */

import type { CadDocument } from '@core/model/types';
import type { z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { sourceName, viewLabel, labelTexts, type Generated } from '../generate';
import { refuseDrawings } from '../codes';
import type { DrawingRecord, ViewSpec } from '../model';
import type { viewInputSchema } from '../schemas';

type ViewInput = z.infer<typeof viewInputSchema>;

/** Views as given -> `ViewSpec`s; a string is the view name, a detail needs its window (DRW_VIEW_INVALID text otherwise). */
export function normaliseViews(inputs: readonly ViewInput[]): ViewSpec[] | string {
  const views: ViewSpec[] = [];
  for (const input of inputs) {
    const spec: ViewSpec = typeof input === 'string' ? { view: input } : input;
    const window = spec.window;
    if (spec.view === 'detail') {
      if (window === undefined || !(window.min[0] < window.max[0] && window.min[1] < window.max[1]))
        return 'a detail view needs window { min [x, y], max [x, y] } with min below max on both axes';
    } else if (window !== undefined) return `a ${spec.view} view takes no window`;
    views.push({
      view: spec.view,
      ...(spec.direction === undefined ? {} : { direction: spec.direction }),
      ...(spec.cutAt === undefined ? {} : { cutAt: spec.cutAt }),
      ...(window === undefined ? {} : { window: { min: [window.min[0], window.min[1]], max: [window.max[0], window.max[1]] } }),
    });
  }
  return views;
}

/** The refusal of a non-mm document, or null. */
export const unitsRefusal = (doc: CadDocument, command: string): CommandResult | null =>
  doc.units === 'mm' ? null : refuseDrawings(doc, command, 'DRW_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);

/** `data.drawings[]` row of a drawing generated now. */
export function drawingRow(doc: CadDocument, record: DrawingRecord, generated: Generated): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    source: sourceName(doc, record),
    sourceKind: record.source.kind,
    viewStyle: record.viewStyle,
    views: record.views.map(viewLabel),
    paper: record.paper,
    scale: generated.rendered.scale,
    revision: record.revision,
    contentHash: record.contentHash,
    svgSha256: record.svgHash,
    objects: generated.read.members.length,
    labels: labelTexts(generated.rendered.labels),
    keyPlanVolumes: generated.read.keyPlan.length,
    fits: generated.rendered.fits,
  };
}
