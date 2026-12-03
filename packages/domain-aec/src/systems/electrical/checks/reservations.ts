/** Cableway reservations (S3P-ELE-02): a reservation keeps space for a tray that is not designed yet; every reservation that carries cables is reported once so it gets converted. */

import type { Cable, ElectricalSlice } from '../model';
import type { ContainmentGraph } from '../graph/containmentGraph';
import type { Finding } from './finding';

/** One ELC_RESERVATION_UNDESIGNED warning per reservation run that still carries at least one routed cable. */
export function reservationFindings(electrical: ElectricalSlice, graph: ContainmentGraph, byEdge: ReadonlyMap<string, Cable[]>): Finding[] {
  const cablesOf = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (electrical.runs[edge.runId]?.type !== 'reservation') continue;
    for (const cable of byEdge.get(edge.id) ?? []) cablesOf.set(edge.runId, (cablesOf.get(edge.runId) ?? new Set<string>()).add(cable.id));
  }
  return [...cablesOf].map(([runId, cables]) => ({
    code: 'ELC_RESERVATION_UNDESIGNED',
    severity: 'warning' as const,
    message: `reservation ${runId} carries ${cables.size} cable(s) but no tray is designed in it yet: convert it with route_containment of a spec type`,
    ids: [runId, ...cables],
    detail: { runId, cables: cables.size },
  }));
}
