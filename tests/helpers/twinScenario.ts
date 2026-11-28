import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import { memoryTimeSeries, withSeries, type MemoryTimeSeries } from './memoryTimeSeries';

export const WIDE_CSV = [
  'time,temp_a,temp_b,note',
  '2026-11-28T10:00:00Z,10,100,x',
  '2026-11-28T10:01:00Z,20,200,y',
  '2026-11-28T10:02:00+00:00,30,,z',
].join('\n');

export const T0 = Date.UTC(2026, 10, 28, 10, 0, 0);
export const MINUTE = 60_000;

export interface Scenario {
  readonly port: MemoryTimeSeries;
  readonly ctx: ExecutionContext;
  readonly doc: CadDocument;
  readonly boxes: [string, string];
}

/** Two boxes tagged temp_a / temp_b and a bound wide CSV source `src`; no binding yet. */
export function scenario(): Scenario {
  const port = memoryTimeSeries();
  const ctx = withSeries(port);
  let doc = createEmptyDocument();
  const boxes = ['temp_a', 'temp_b'].map((tag) => {
    const added = execute(doc, 'add_box', { size: [1, 1, 1] }, ctx);
    doc = execute(added.document, 'set_entity_name', { id: added.affected[0], tags: [tag] }, ctx).document;
    return added.affected[0] as string;
  }) as [string, string];
  doc = execute(doc, 'bind_data_source', { id: 'src', text: WIDE_CSV }, ctx).document;
  return { port, ctx, doc, boxes };
}

/** `scenario()` plus byProperty bindings of both tags and a stops colour map `map` (0 blue .. 100 red, linear data). */
export function colouredScenario(): Scenario & { readonly map: string } {
  const base = scenario();
  let doc = base.doc;
  for (const tag of ['temp_a', 'temp_b'])
    doc = execute(doc, 'set_tag_binding', { id: `b_${tag}`, sourceId: 'src', tag }, base.ctx).document;
  doc = execute(
    doc,
    'colour_by_live_value',
    {
      id: 'map',
      stops: [
        { value: 0, colour: '#0000ff' },
        { value: 100, colour: '#ff0000' },
      ],
    },
    base.ctx,
  ).document;
  return { ...base, doc, map: 'map' };
}
