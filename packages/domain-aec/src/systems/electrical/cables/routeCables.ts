/** `route_cables` (ELC §4, TR-ELC-03/04): shortest path of every cable through the containment of its class; the path is stored on the cable. */

import { markerCountBound } from '../markers/deriveMarkers';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../codes';
import { buildGraph } from '../graph/containmentGraph';
import { routeCable, type ReachCache } from '../graph/routeCable';
import { MAX_ELECTRICAL_RECORDS, getElectrical, withElectrical, type Cable, type CablePath } from '../model';
import { endPoint } from './ends';
import { selectCables } from './select';
import { wayLoads } from './wayChoice';

/**
 * @affects systems.electrical.paths[cable id] (replaced for every routed cable)
 * @invariant Dijkstra on length over edges whose class equals the cable's (default matrix), ties by node key then edge id: the same document gives the same paths; ends drop straight to the closest compatible containment point; the ways of a duct bank are filled least-filled first (a way that would exceed the NEC conduit limit is skipped while another fits)
 * @failure unknown cable -> ELC_UNKNOWN_CABLE; no cables selected -> ELC_UNKNOWN_CABLE; every selected cable unroutable -> ELC_UNROUTABLE (detail.failures); some unroutable -> the others are routed and data.failures names the rest
 */
export const routeCables = defineCommand({
  name: 'route_cables',
  description:
    'Route cables through the containment graph: each end drops straight to the closest run of its segregation class (cables of one class spread over the ways of a duct bank, least filled first, and no way is filled past the NEC limit while another fits) (a vertical drop when the tray is directly above), then the shortest path along the runs ' +
    '(corner-to-corner leg lengths) is stored as the cable path. Pass cableIds (tags or ids) or all: true. Result data.cables = [{ id, tag, routedLengthMm, startDropMm, endDropMm, runs, edgeIds }], data.failures = [{ tag, code: "ELC_UNROUTABLE", reason }]. ' +
    'Re-run after changing containment; check_electrical reports paths a containment edit broke. Next: cable_schedule, check_electrical.',
  params: z.object({
    cableIds: z.array(z.string()).describe('Cable tags or ids to route.').optional(),
    all: z.boolean().describe('Route every cable of the document.').optional(),
  }),
  run: (doc, { cableIds, all }): CommandResult => {
    const electrical = getElectrical(doc);
    const selected = selectCables(electrical, cableIds, all);
    if (!selected.ok) return refuse(doc, 'route_cables', 'ELC_UNKNOWN_CABLE', selected.reason, [], ['cableIds']);
    const graph = buildGraph(electrical);
    const cache: ReachCache = new Map();
    const selectedIds = new Set(selected.cables.map((cable) => cable.id));
    const ways = wayLoads(electrical, graph, (cable) => !selectedIds.has(cable.id));
    const paths: Record<string, CablePath> = {};
    const routed: Array<{ cable: Cable; path: CablePath }> = [];
    const failures: Array<{ tag: string; code: string; reason: string }> = [];
    for (const cable of selected.cables) {
      const [from, to] = [endPoint(doc, cable.from), endPoint(doc, cable.to)];
      if (!from.ok || !to.ok) {
        failures.push({ tag: cable.tag, code: 'ELC_CABLE_END_UNKNOWN', reason: from.ok ? (to as { reason: string }).reason : from.reason });
        continue;
      }
      const choice = ways.choiceFor(cable.odMm);
      let result = routeCable(graph, cable.segregation, from.point, to.point, cache, choice);
      // every compatible way is over the limit: take the least filled one anyway, check_electrical then reports ELC_CONDUIT_FILL
      if (!result.ok && choice !== undefined)
        result = routeCable(graph, cable.segregation, from.point, to.point, cache, {
          ...choice,
          allow: () => true,
          salt: `${choice.salt}#any`,
        });
      if (!result.ok) failures.push({ tag: cable.tag, code: 'ELC_UNROUTABLE', reason: result.reason });
      else {
        paths[cable.id] = result.path;
        ways.add(cable.odMm, result.path.edgeIds);
        routed.push({ cable, path: result.path });
      }
    }
    if (routed.length === 0)
      return refuse(
        doc,
        'route_cables',
        'ELC_UNROUTABLE',
        failures.map((failure) => `${failure.tag}: ${failure.reason}`).join('; '),
        selected.cables.map((cable) => cable.id),
        [],
        { failures },
      );
    const routedSlice = { ...electrical, paths: { ...electrical.paths, ...paths } };
    if (markerCountBound(routedSlice) > MAX_ELECTRICAL_RECORDS)
      return refuse(
        doc,
        'route_cables',
        'ELC_MARKER_INVALID',
        `the new routes would give more than ${MAX_ELECTRICAL_RECORDS} cable markers: remove or thin the markers (remove_cable_markers, a longer interval) first`,
        [],
        ['cableIds'],
      );
    const next = withElectrical(doc, routedSlice);
    const total = routed.reduce((sum, entry) => sum + entry.path.routedLengthMm, 0);
    return {
      document: next,
      summary:
        `Routed ${routed.length} cable(s), ${+(total / 1000).toFixed(3)} m in total` +
        (failures.length > 0
          ? `; ${failures.length} unroutable: ${failures.map((failure) => `${failure.tag} (${failure.reason})`).join('; ')}`
          : '') +
        '.',
      affected: routed.map((entry) => entry.cable.id),
      data: {
        cables: routed.map(({ cable, path }) => ({
          id: cable.id,
          tag: cable.tag,
          routedLengthMm: path.routedLengthMm,
          startDropMm: path.startDropMm,
          endDropMm: path.endDropMm,
          runs: path.runIds,
          edgeIds: path.edgeIds,
        })),
        failures,
      },
    };
  },
});
