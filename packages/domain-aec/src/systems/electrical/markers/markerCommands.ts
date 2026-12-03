/** `place_cable_markers`, `remove_cable_markers`, `marker_schedule` (FR-S3P-08, FR-ELC-04/05/11): cable markers at the ends, along the route at an interval and at containment entries, with a schedule. */

import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import { exportRefusal } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { toCsv } from '@lib/csv';
import { refuse } from '../codes';
import { selectCables } from '../cables/select';
import { pathProblem } from '../checks/checkElectrical';
import { buildGraph } from '../graph/containmentGraph';
import { MAX_ELECTRICAL_RECORDS, MIN_MARKER_INTERVAL_MM, getElectrical, withElectrical, type Cable, type MarkerSpec } from '../model';
import { markerCountBound, markerTag, withDerivedMarkers } from './deriveMarkers';

const cableSelection = {
  cableIds: z.array(z.string().min(1)).max(200000).describe('Cable tags or ids.').optional(),
  all: z.boolean().describe('Every cable of the document.').optional(),
};

/**
 * @affects systems.electrical.markerSpecs[cable id], systems.electrical.markers / markerOrder (derived)
 * @invariant markers are derived from the stored route (route_cables) and re-derived whenever routes, cables or specs change; the tag is `<current cable tag>-F|T` (ends), `-M<n>` (interval n), `-E<n>` (n-th run entered); atomic: one unrouted cable refuses the whole call; calling again replaces the spec of the named cables
 * @failure unknown / no cables -> ELC_UNKNOWN_CABLE; nothing to place (atEnds false, no intervalMm, atTrayEntries false) -> ELC_MARKER_INVALID; a cable without a stored route -> ELC_CABLE_UNROUTED
 */
export const placeCableMarkers = defineCommand({
  name: 'place_cable_markers',
  description:
    'Place cable markers on routed cables: at both ends (atEnds, default true), every intervalMm of routed length from the first end, and where the route enters each containment run (atTrayEntries). ' +
    'Tags come from the cable tag: <tag>-F / <tag>-T (ends), <tag>-M<n> (interval), <tag>-E<n> (run entries). Markers follow the route: re-run route_cables and they move; marker_schedule lists them. Pass cableIds (tags or ids) or all: true; all cables must be routed. ' +
    'data = { cables, markers: [{ id, tag, cable, kind, distanceMm }] }.',
  params: z.object({
    ...cableSelection,
    atEnds: z.boolean().describe('A marker at each cable end (default true).').optional(),
    intervalMm: z
      .number()
      .min(MIN_MARKER_INTERVAL_MM)
      .max(1e9)
      .describe('A marker every this many mm of routed length (default none).')
      .optional(),
    atTrayEntries: z.boolean().describe('A marker where the route enters each containment run (default false).').optional(),
  }),
  run: (doc, { cableIds, all, atEnds, intervalMm, atTrayEntries }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuse(doc, 'place_cable_markers', code, message, ids, paths);
    const electrical = getElectrical(doc);
    const selected = selectCables(electrical, cableIds, all);
    if (!selected.ok) return fail('ELC_UNKNOWN_CABLE', selected.reason, [], ['cableIds']);
    const spec: MarkerSpec = {
      atEnds: atEnds ?? true,
      atTrayEntries: atTrayEntries ?? false,
      ...(intervalMm === undefined ? {} : { intervalMm }),
    };
    if (!spec.atEnds && spec.intervalMm === undefined && !spec.atTrayEntries)
      return fail('ELC_MARKER_INVALID', 'nothing to place: give atEnds true, intervalMm or atTrayEntries true');
    const unrouted = selected.cables.filter((cable) => !Object.hasOwn(electrical.paths, cable.id));
    if (unrouted.length > 0)
      return fail(
        'ELC_CABLE_UNROUTED',
        `no stored route for ${unrouted
          .slice(0, 5)
          .map((cable) => cable.tag)
          .join(', ')}${unrouted.length > 5 ? ' ...' : ''}`,
        unrouted.map((cable) => cable.id),
      );
    const specs = { ...(electrical.markerSpecs ?? {}), ...Object.fromEntries(selected.cables.map((cable) => [cable.id, spec])) };
    if (markerCountBound({ ...electrical, markerSpecs: specs }) > MAX_ELECTRICAL_RECORDS)
      return fail(
        'ELC_MARKER_INVALID',
        `the markers would exceed ${MAX_ELECTRICAL_RECORDS}: use a longer interval or fewer cables`,
        [],
        ['intervalMm'],
      );
    const next = withDerivedMarkers({ ...electrical, markerSpecs: specs });
    const chosen = new Set(selected.cables.map((cable) => cable.id));
    const made = (next.markerOrder ?? []).flatMap((id) =>
      next.markers?.[id] !== undefined && chosen.has(next.markers[id].cableId) ? [next.markers[id]] : [],
    );
    const tagOf = (cableId: string): string => (electrical.cables[cableId] as Cable).tag;
    return {
      document: withElectrical(doc, next),
      summary: `Placed ${made.length} marker(s) on ${selected.cables.length} cable(s) (ends ${spec.atEnds}, interval ${spec.intervalMm ?? 'none'} mm, tray entries ${spec.atTrayEntries}).`,
      affected: made.map((marker) => marker.id),
      data: {
        cables: selected.cables.map((cable) => cable.tag),
        markers: made.map((marker) => ({
          id: marker.id,
          tag: markerTag(tagOf(marker.cableId), marker),
          cable: tagOf(marker.cableId),
          kind: marker.kind,
          distanceMm: marker.distanceMm,
        })),
      },
    };
  },
});

/**
 * @affects systems.electrical.markerSpecs / markers (entries of the named cables removed)
 * @failure unknown / no cables -> ELC_UNKNOWN_CABLE
 */
export const removeCableMarkers = defineCommand({
  name: 'remove_cable_markers',
  description: 'Remove the markers of cables (tags or ids, or all: true); the cables and their routes stay. data.removed = marker count.',
  params: z.object(cableSelection),
  run: (doc, { cableIds, all }): CommandResult => {
    const electrical = getElectrical(doc);
    const selected = selectCables(electrical, cableIds, all);
    if (!selected.ok) return refuse(doc, 'remove_cable_markers', 'ELC_UNKNOWN_CABLE', selected.reason, [], ['cableIds']);
    const gone = new Set(selected.cables.map((cable) => cable.id));
    const specs = Object.fromEntries(Object.entries(electrical.markerSpecs ?? {}).filter(([id]) => !gone.has(id)));
    const removed = (electrical.markerOrder ?? []).filter((id) => gone.has(electrical.markers?.[id]?.cableId ?? ''));
    if (removed.length === 0 && Object.keys(specs).length === Object.keys(electrical.markerSpecs ?? {}).length)
      return { document: doc, summary: 'No markers on the named cables; nothing removed.', affected: [], data: { removed: 0 } };
    return {
      document: withElectrical(doc, withDerivedMarkers({ ...electrical, markerSpecs: specs })),
      summary: `Removed ${removed.length} marker(s) of ${selected.cables.length} cable(s).`,
      affected: removed,
      data: { removed: removed.length },
    };
  },
});

/**
 * @invariant pure query; refused for an export-controlled document without the human confirmation (its data carries a CSV file); stale = the stored route no longer fits the containment (re-route, then the markers follow)
 */
export const markerSchedule = defineCommand({
  name: 'marker_schedule',
  description:
    'Marker schedule: one row per cable marker (tag, cable, kind end | interval | tray_entry, side, distance from the first end in mm, point, containment run, stale when the stored route is broken), in cable then route order, plus a CSV file in data.files. ' +
    'data = { rows, files: [{ fileName, content }], counts { total, byKind } }.',
  annotations: { readOnly: true },
  params: z.object({ ...cableSelection, confirmExportControlled }),
  run: (doc, { cableIds, all, confirmExportControlled: confirmation }, ctx): CommandResult => {
    const gated = exportRefusal(doc, 'marker_schedule', 'data', confirmation, ctx);
    if (gated !== null) return gated;
    const electrical = getElectrical(doc);
    const selected = cableIds === undefined && all !== true ? undefined : selectCables(electrical, cableIds, all);
    if (selected !== undefined && !selected.ok)
      return refuse(doc, 'marker_schedule', 'ELC_UNKNOWN_CABLE', selected.reason, [], ['cableIds']);
    const only = selected === undefined || !selected.ok ? undefined : new Set(selected.cables.map((cable) => cable.id));
    const graph = buildGraph(electrical);
    const rows = (electrical.markerOrder ?? []).flatMap((id) => {
      const marker = electrical.markers?.[id];
      const cable = marker === undefined ? undefined : electrical.cables[marker.cableId];
      if (marker === undefined || cable === undefined || (only !== undefined && !only.has(cable.id))) return [];
      return [
        {
          id,
          tag: markerTag(cable.tag, marker),
          cable: cable.tag,
          kind: marker.kind,
          side: marker.side ?? null,
          distanceMm: Math.round(marker.distanceMm * 1000) / 1000,
          point: [
            Math.round(marker.point[0] * 1000) / 1000,
            Math.round(marker.point[1] * 1000) / 1000,
            Math.round(marker.point[2] * 1000) / 1000,
          ] as [number, number, number],
          run: marker.runId ?? null,
          stale: pathProblem(electrical, graph, cable) !== undefined,
        },
      ];
    });
    const byKind: Record<string, number> = {};
    for (const row of rows) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    const content = toCsv(
      ['tag', 'cable', 'kind', 'side', 'distanceMm', 'x', 'y', 'z', 'run', 'stale'],
      rows.map((row) => [
        row.tag,
        row.cable,
        row.kind,
        row.side,
        row.distanceMm,
        row.point[0],
        row.point[1],
        row.point[2],
        row.run,
        row.stale,
      ]),
    );
    return {
      document: doc,
      summary: `Marker schedule: ${rows.length} marker(s)${rows.some((row) => row.stale) ? ', some on a broken route' : ''}.`,
      affected: [],
      data: { rows, files: [{ fileName: 'cable_markers.csv', content }], counts: { total: rows.length, byKind } },
    };
  },
});
