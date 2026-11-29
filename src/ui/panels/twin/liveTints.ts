// Pure mapping of sample_live_values replies to render-only entity colours, plus the colour-map legend (RV-M7). No React, no three.js.

import { colourOf } from '@core/geometry/liveColours';
import type { LiveColourMap } from '@core/model/twin';
import { isRecord } from '@lib/isRecord';

/** One bound entity of a sample_live_values reply. */
export interface SampleRow {
  readonly entityId: string;
  readonly tag: string;
  readonly value: number | null;
  readonly stale: boolean;
  readonly colour: string | null;
}

/** The rows of `data.rows`, or null when the reply is not a sample_live_values answer. Malformed rows are dropped. */
export function parseSampleRows(data: unknown): SampleRow[] | null {
  if (!isRecord(data) || !Array.isArray(data['rows'])) return null;
  return data['rows'].flatMap((row: unknown): SampleRow[] => {
    if (!isRecord(row) || typeof row['entityId'] !== 'string') return [];
    return [
      {
        entityId: row['entityId'],
        tag: typeof row['tag'] === 'string' ? row['tag'] : '',
        value: typeof row['value'] === 'number' ? row['value'] : null,
        stale: row['stale'] === true,
        colour: typeof row['colour'] === 'string' ? row['colour'] : null,
      },
    ];
  });
}

/**
 * entity id -> colour override. A row's own colour wins (the core already gives a stale value the map's stale colour); a stale row
 * without one takes `staleColour`; rows with neither colour nor staleness paint nothing. The last row of an entity wins.
 */
export function liveTintsFromRows(rows: readonly SampleRow[], staleColour: string | undefined): ReadonlyMap<string, string> {
  const tints = new Map<string, string>();
  for (const row of rows) {
    const colour = row.colour ?? (row.stale ? staleColour : undefined);
    if (colour !== undefined) tints.set(row.entityId, colour);
  }
  return tints;
}

interface LegendStop {
  /** 0..1 along the ramp. */
  readonly offset: number;
  readonly colour: string;
}

export interface Legend {
  readonly min: number;
  readonly max: number;
  readonly stops: readonly LegendStop[];
}

const LEGEND_SAMPLES = 12;

/** The value range of `map` and its colours sampled along it (the legend gradient); null for a degenerate range. */
export function legendOf(map: LiveColourMap): Legend | null {
  const [min, max] = 'stops' in map ? [map.stops[0]?.value, map.stops[map.stops.length - 1]?.value] : [map.min, map.max];
  if (min === undefined || max === undefined || !(max > min)) return null;
  const stops = Array.from({ length: LEGEND_SAMPLES }, (_, i): LegendStop => {
    const offset = i / (LEGEND_SAMPLES - 1);
    return { offset, colour: colourOf(map, min + offset * (max - min)) };
  });
  return { min, max, stops };
}

/** CSS `linear-gradient` of a legend, left to right. */
export const legendGradient = (legend: Legend): string =>
  `linear-gradient(to right, ${legend.stops.map((stop) => `${stop.colour} ${(stop.offset * 100).toFixed(1)}%`).join(', ')})`;
