/**
 * Live colours of the digital twin (RV1 RV-M7): the active colour map evaluated over the tag bindings at a data time, and the document as the
 * renderers draw it (colour override on the bound entities, appearance cleared for them).
 * @invariant pure: the time is a parameter (an explicit time, else the replay head, else the latest sample); the host clock is never read
 * @invariant the live-mode stale test measures against the newest sample among the evaluated tags, not against a wall clock
 */

import type { CadDocument, Entity } from '../model/types';
import type { ColourPreset, LiveColourMap, TagBinding, TwinModel } from '../model/twin';
import { maxOf } from '../lib/arrayExtrema';
import { parseHexRgb } from '../lib/isHexColor';
import { type SeriesReader, createSeriesReader, latestOf, readAt } from './twinValues';
import type { TimeSeriesPort } from './timeSeries';

const PRESET_ANCHORS: Readonly<Record<ColourPreset, readonly string[]>> = {
  viridis: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'],
  thermal: ['#000004', '#57106e', '#bc3754', '#f98e09', '#fcffa4'],
  diverging: ['#3b4cc0', '#8db0fe', '#dddddd', '#f4987a', '#b40426'],
};

const channel = (n: number): string =>
  Math.round(Math.min(255, Math.max(0, n)))
    .toString(16)
    .padStart(2, '0');

function blend(a: string, b: string, u: number): string {
  const [ar, ag, ab] = parseHexRgb(a) ?? [0, 0, 0];
  const [br, bg, bb] = parseHexRgb(b) ?? [0, 0, 0];
  return `#${channel(ar + (br - ar) * u)}${channel(ag + (bg - ag) * u)}${channel(ab + (bb - ab) * u)}`;
}

function along(colours: readonly string[], u: number): string {
  const scaled = Math.min(1, Math.max(0, u)) * (colours.length - 1);
  const i = Math.min(colours.length - 2, Math.floor(scaled));
  return blend(colours[i] as string, colours[i + 1] as string, scaled - i);
}

/** Colour of `value` on `map` (stops blend linearly in RGB and clamp outside; a preset spans min..max). */
export function colourOf(map: LiveColourMap, value: number): string {
  if ('preset' in map) return along(PRESET_ANCHORS[map.preset], (value - map.min) / (map.max - map.min));
  const { stops } = map;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (first === undefined || last === undefined) return map.noDataColour;
  if (value <= first.value) return first.colour;
  if (value >= last.value) return last.colour;
  const j = stops.findIndex((stop) => stop.value >= value);
  const upper = stops[j] as (typeof stops)[number];
  const lower = stops[j - 1] as (typeof stops)[number];
  return blend(lower.colour, upper.colour, (value - lower.value) / (upper.value - lower.value));
}

export interface BindingValue {
  readonly bindingId: string;
  readonly sourceId: string;
  readonly tag: string;
  readonly entityIds: ReadonlyArray<string>;
  /** raw * scale + offset; null when the tag has no sample at the time. */
  readonly value: number | null;
  readonly sampleMs: number | null;
  readonly stale: boolean;
  /** The map's colour; null when no map is given. */
  readonly colour: string | null;
}

/** The time values are read at: an explicit time, else the replay head, else null (the latest sample). */
export function dataTimeOf(twin: TwinModel | undefined, atMs: number | null): number | null {
  return atMs ?? twin?.playback?.atMs ?? null;
}

export function bindingsOf(twin: TwinModel, map: LiveColourMap | null): TagBinding[] {
  const all = Object.values(twin.bindings);
  const ids = map?.bindingIds;
  return ids === undefined ? all : all.filter((binding) => ids.includes(binding.id));
}

/** Every binding in `bindings` read at `atMs` (null = latest sample) and coloured by `map` (null = no colours). */
export function evaluateBindings(
  bindings: ReadonlyArray<TagBinding>,
  reader: SeriesReader,
  map: LiveColourMap | null,
  atMs: number | null,
  interpolation: 'sample_hold' | 'linear' = map?.interpolation ?? 'sample_hold',
): BindingValue[] {
  const readings = bindings.map((binding) => {
    const series = reader.series(binding.sourceId, binding.tag);
    return series === null ? null : atMs === null ? latestOf(series) : readAt(series, atMs, interpolation);
  });
  const reference = atMs ?? maxOf(readings.map((reading) => reading?.sampleMs ?? -Infinity));
  return bindings.map((binding, i) => {
    const reading = readings[i] ?? null;
    const base = { bindingId: binding.id, sourceId: binding.sourceId, tag: binding.tag, entityIds: binding.entityIds };
    if (reading === null) return { ...base, value: null, sampleMs: null, stale: false, colour: map === null ? null : map.noDataColour };
    const value = reading.value * (binding.scale ?? 1) + (binding.offset ?? 0);
    const stale = map?.staleAfterS !== undefined && reference - reading.sampleMs > map.staleAfterS * 1000;
    const colour = map === null ? null : stale ? map.staleColour : colourOf(map, value);
    return { ...base, value, sampleMs: reading.sampleMs, stale, colour };
  });
}

function recoloured(entity: Entity, colour: string): Entity {
  const copy: Record<string, unknown> = { ...entity, color: colour };
  delete copy['appearance'];
  delete copy['faceColors'];
  return copy as unknown as Entity;
}

/**
 * `doc` with the entities of every binding of the active colour map painted at `atMs` (null: the replay head, else the latest sample); the same
 * object when there is no active map, no port or nothing to paint. `reader` lets a caller (an animation) share the loaded series between frames.
 */
export function documentWithLiveColours(
  doc: CadDocument,
  port: TimeSeriesPort | null,
  atMs: number | null,
  reader?: SeriesReader,
): CadDocument {
  const twin = doc.twin;
  const map = twin?.activeColourMapId === undefined ? undefined : twin.colourMaps[twin.activeColourMapId];
  if (twin === undefined || map === undefined || (port === null && reader === undefined)) return doc;
  const source = reader ?? createSeriesReader(twin, port as TimeSeriesPort);
  const values = evaluateBindings(bindingsOf(twin, map), source, map, dataTimeOf(twin, atMs));
  let entities: Record<string, Entity> | null = null;
  for (const bound of values) {
    for (const id of bound.entityIds) {
      const entity = (entities ?? doc.entities)[id];
      if (entity === undefined || bound.colour === null) continue;
      entities ??= { ...doc.entities };
      entities[id] = recoloured(entity, bound.colour);
    }
  }
  return entities === null ? doc : { ...doc, entities };
}
