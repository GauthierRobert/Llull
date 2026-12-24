// Pure views of the digital-twin slice for the Data panel (RV-M7): the set-up workflow (sources → bindings → colour map → time) and
// the latest readings of the bound entities, placed on the active colour map's scale. No React; nothing here is recomputed by a command.

import type { LiveColourMap, TwinModel } from '@core/model/twin';
import type { WorkflowStepView } from '@ui/kit/PanelParts';
import { legendOf, type SampleRow } from '@ui/viewModel/liveTints';

export type TwinStep = 'sources' | 'bindings' | 'colours' | 'time';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One cell per set-up step and the step the next action belongs to (null once a colour map is on). */
export function twinWorkflow(twin: TwinModel | undefined): { steps: WorkflowStepView[]; next: TwinStep | null } {
  const sources = Object.keys(twin?.sources ?? {}).length;
  const bindings = Object.keys(twin?.bindings ?? {}).length;
  const map = twin?.activeColourMapId === undefined ? undefined : twin.colourMaps[twin.activeColourMapId];
  const steps: WorkflowStepView[] = [
    { id: 'sources', label: 'Sources', status: sources > 0 ? 'done' : 'todo', detail: sources > 0 ? plural(sources, 'source') : 'to do' },
    { id: 'bindings', label: 'Bind', status: bindings > 0 ? 'done' : 'todo', detail: bindings > 0 ? plural(bindings, 'tag') : 'to do' },
    { id: 'colours', label: 'Colour', status: map === undefined ? 'todo' : 'done', detail: map === undefined ? 'to do' : map.name },
    { id: 'time', label: 'Time', status: 'optional', detail: twin?.playback === undefined ? 'Live' : 'Replay' },
  ];
  const next = steps.find((step) => step.status === 'todo')?.id;
  return { steps, next: next === undefined ? null : (next as TwinStep) };
}

export interface ReadingView {
  readonly key: string;
  readonly entityId: string;
  readonly label: string;
  readonly tag: string;
  readonly value: number | null;
  readonly stale: boolean;
  readonly colour: string | null;
  /** 0..1 along the colour map's range (clamped); null without a value or a usable map. */
  readonly position: number | null;
  /** The value lies outside the colour map's range. */
  readonly outOfRange: boolean;
}

export interface ReadingsView {
  readonly rows: readonly ReadingView[];
  readonly min: number | null;
  readonly max: number | null;
  readonly stale: number;
  readonly noData: number;
}

/** The readings, highest value first (no value last), each placed on `map`'s scale; `labelOf` names an entity. */
export function readingsView(
  rows: readonly SampleRow[],
  map: LiveColourMap | undefined,
  labelOf: (entityId: string) => string,
): ReadingsView {
  const legend = map === undefined ? null : legendOf(map);
  const readings = rows.map((row, index): ReadingView => {
    const span = legend === null ? null : legend.max - legend.min;
    const raw = row.value === null || legend === null || span === null ? null : (row.value - legend.min) / span;
    return {
      key: `${row.entityId}:${row.tag}:${index}`,
      entityId: row.entityId,
      label: labelOf(row.entityId),
      tag: row.tag,
      value: row.value,
      stale: row.stale,
      colour: row.colour,
      position: raw === null ? null : Math.min(1, Math.max(0, raw)),
      outOfRange: raw !== null && (raw < 0 || raw > 1),
    };
  });
  readings.sort((a, b) => (b.value ?? Number.NEGATIVE_INFINITY) - (a.value ?? Number.NEGATIVE_INFINITY));
  const values = readings.flatMap((reading) => (reading.value === null ? [] : [reading.value]));
  return {
    rows: readings,
    min: values.length === 0 ? null : Math.min(...values),
    max: values.length === 0 ? null : Math.max(...values),
    stale: readings.filter((reading) => reading.stale).length,
    noData: readings.filter((reading) => reading.value === null).length,
  };
}
