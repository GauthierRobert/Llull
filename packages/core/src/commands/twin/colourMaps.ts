/** colour_by_live_value and clear_live_colours (RV1 RV-M7): the live colour map that renders paint on the bound entities. */

import type { LiveColourMap } from '../../model/twin';
import { COLOUR_PRESETS } from '../../model/twin';
import { isHexColor } from '../../lib/isHexColor';
import { nextId } from '../../lib/id';
import { defineCommand, z } from '../schema';
import type { CommandResult } from '../types';
import { isTwinId, refuse, twinOf, withTwin } from './twinModel';

const stopSchema = z.object({
  value: z.number().describe('Value (after scale / offset) at which this colour is reached.'),
  colour: z.string().describe('Colour "#rrggbb".'),
});

/**
 * @affects adds or replaces 1 live colour map and makes it the active one (affected: [mapId], id `cmap-<step>.<k>` unless `id` is given)
 * @invariant exactly one of stops (2..16, strictly ascending) or preset with min < max; colours are #rrggbb
 * @failure TWIN_MAP_INVALID | TWIN_NO_BINDINGS | TWIN_BINDING_UNKNOWN | TWIN_ID_INVALID -> no-op
 */
export const colourByLiveValue = defineCommand({
  name: 'colour_by_live_value',
  description:
    'Colour the bound entities by their live data value and make this the active live colour map (render_view, render_realistic and render_animation paint it ' +
    'at `dataTime`, else at the replay head, else at the latest sample; the bound entities get the colour and lose their appearance). Give EITHER `stops` (2..16, ' +
    'strictly ascending values with "#rrggbb" colours, blended linearly, clamped outside) OR `preset` ("viridis", "thermal", "diverging") with `min` < `max`. ' +
    '`interpolation`: "sample_hold" (default, the previous sample) or "linear" (blend between samples). `staleAfterS`: a sample older than this many seconds ' +
    '(against the read time, or against the newest sample in live mode) shows `staleColour`; no sample shows `noDataColour`. `bindingIds` limits the map to ' +
    'some bindings (default all). Errors: TWIN_MAP_INVALID, TWIN_NO_BINDINGS, TWIN_BINDING_UNKNOWN. Returns the map id in affected[0].',
  params: z.object({
    id: z.string().optional().describe('Map id; an existing one is replaced. Default: a generated cmap-<step>.<k>.'),
    name: z.string().optional().describe('Display name for the legend. Default: the id.'),
    bindingIds: z.array(z.string()).optional().describe('Bindings the map paints (set_tag_binding ids). Default: every binding.'),
    stops: z.array(stopSchema).optional().describe('Colour stops, ascending by value (2..16). Not together with preset.'),
    preset: z.enum(COLOUR_PRESETS).optional().describe('Built-in ramp over min..max. Not together with stops.'),
    min: z.number().optional().describe('Value at the start of the preset ramp (preset only).'),
    max: z.number().optional().describe('Value at the end of the preset ramp, > min (preset only).'),
    interpolation: z.enum(['sample_hold', 'linear']).optional().describe('How a value between two samples is read. Default "sample_hold".'),
    staleAfterS: z.number().optional().describe('Seconds after which a sample counts as stale (> 0). Default: never stale.'),
    staleColour: z.string().optional().describe('Colour of a stale value "#rrggbb". Default "#808080".'),
    noDataColour: z.string().optional().describe('Colour when the tag has no sample yet "#rrggbb". Default "#404040".'),
  }),
  run: (doc, params) => {
    const command = 'colour_by_live_value';
    const twin = twinOf(doc);
    const invalid = (message: string): CommandResult =>
      refuse(doc, command, 'TWIN_MAP_INVALID', message, 'give stops (2..16 ascending { value, colour }) or preset with min < max');
    const id = params.id ?? nextId('cmap');
    if (!isTwinId(id))
      return refuse(doc, command, 'TWIN_ID_INVALID', `'${id}' is not a valid id`, 'use letters, digits, _ . - (at most 64)', [id]);
    if (Object.keys(twin.bindings).length === 0)
      return refuse(doc, command, 'TWIN_NO_BINDINGS', 'the document has no tag binding to colour', 'set_tag_binding first');
    const unknown = (params.bindingIds ?? []).filter((bindingId) => !Object.hasOwn(twin.bindings, bindingId));
    if (unknown.length > 0)
      return refuse(
        doc,
        command,
        'TWIN_BINDING_UNKNOWN',
        `no tag binding ${unknown.join(', ')}`,
        'list_data_sources shows the bindings',
        unknown,
      );
    const staleColour = params.staleColour ?? '#808080';
    const noDataColour = params.noDataColour ?? '#404040';
    if (!isHexColor(staleColour) || !isHexColor(noDataColour)) return invalid('staleColour and noDataColour must be #rrggbb');
    if (params.staleAfterS !== undefined && !(params.staleAfterS > 0)) return invalid('staleAfterS must be a positive number');
    if ((params.stops === undefined) === (params.preset === undefined)) return invalid('give exactly one of stops or preset');
    const base = {
      id,
      name: params.name ?? id,
      ...(params.bindingIds === undefined ? {} : { bindingIds: params.bindingIds }),
      interpolation: params.interpolation ?? 'sample_hold',
      ...(params.staleAfterS === undefined ? {} : { staleAfterS: params.staleAfterS }),
      staleColour,
      noDataColour,
    } as const;
    let map: LiveColourMap;
    if (params.stops !== undefined) {
      const { stops } = params;
      if (stops.length < 2 || stops.length > 16) return invalid(`stops must list 2..16 entries, got ${stops.length}`);
      if (!stops.every((stop) => isHexColor(stop.colour))) return invalid('every stop needs a finite value and a #rrggbb colour');
      if (!stops.every((stop, i) => i === 0 || stop.value > (stops[i - 1]?.value ?? Infinity)))
        return invalid('stop values must be strictly ascending');
      map = { ...base, stops };
    } else {
      const { min, max } = params;
      if (min === undefined || max === undefined || !(min < max)) return invalid('a preset needs finite min < max');
      map = { ...base, preset: params.preset as NonNullable<typeof params.preset>, min, max };
    }
    return {
      document: withTwin(doc, { ...twin, colourMaps: { ...twin.colourMaps, [id]: map }, activeColourMapId: id }),
      summary: `Live colour map ${id} active: ${'stops' in map ? `${map.stops.length} stops` : `${map.preset} ${map.min}..${map.max}`}, ${map.interpolation}, ${map.bindingIds === undefined ? Object.keys(twin.bindings).length : map.bindingIds.length} binding(s).`,
      affected: [id],
    };
  },
});

/**
 * @affects deactivates the live colour map (deleteMaps: removes every map)
 * @failure no active map and nothing to delete -> no-op
 */
export const clearLiveColours = defineCommand({
  name: 'clear_live_colours',
  description:
    'Stop painting live data colours: the active live colour map is deactivated (renders show the normal colours again). `deleteMaps` true also deletes every ' +
    'colour map. Data sources and bindings stay. With no active map (and deleteMaps false) nothing changes.',
  params: z.object({ deleteMaps: z.boolean().optional().describe('true: delete the colour maps too. Default false.') }),
  run: (doc, { deleteMaps }) => {
    const twin = twinOf(doc);
    if (twin.activeColourMapId === undefined && !(deleteMaps === true && Object.keys(twin.colourMaps).length > 0))
      return { document: doc, summary: 'No active live colour map: nothing to clear.', affected: [] };
    const { activeColourMapId } = twin;
    const rest = { sources: twin.sources, bindings: twin.bindings, ...(twin.playback === undefined ? {} : { playback: twin.playback }) };
    const deleted = deleteMaps === true ? Object.keys(twin.colourMaps) : [];
    return {
      document: withTwin(doc, { ...rest, colourMaps: deleteMaps === true ? {} : twin.colourMaps }),
      summary: `Live colours cleared (map ${activeColourMapId ?? 'none'} deactivated${deleted.length === 0 ? '' : `, ${deleted.length} map(s) deleted`}).`,
      affected: [...(activeColourMapId === undefined ? [] : [activeColourMapId]), ...deleted.filter((key) => key !== activeColourMapId)],
    };
  },
});
