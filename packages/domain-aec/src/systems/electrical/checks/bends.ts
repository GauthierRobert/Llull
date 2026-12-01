/** Bend checks: cable minimum bend radius against every containment bend its path passes (ELC_BEND_RADIUS) and conduit bend totals between pull points (ELC_CONDUIT_BENDS). */

import { PULLING_RULES } from '../rules/ruleSets';
import type { ContainmentGraph } from '../graph/containmentGraph';
import type { Cable, ElectricalSlice } from '../model';
import type { Finding } from './finding';

/** Bends a stored path passes: consecutive edges of one run on adjacent legs meet at the corner between them. */
export function bendsOnPath(
  graph: ContainmentGraph,
  edgeIds: readonly string[],
): Array<{ runId: string; corner: number; radiusMm: number }> {
  const found: Array<{ runId: string; corner: number; radiusMm: number }> = [];
  for (let k = 0; k + 1 < edgeIds.length; k++) {
    const [a, b] = [graph.byId.get(edgeIds[k] as string), graph.byId.get(edgeIds[k + 1] as string)];
    if (a === undefined || b === undefined || a.runId !== b.runId || a.partition !== b.partition || Math.abs(a.leg - b.leg) !== 1) continue;
    const corner = Math.max(a.leg, b.leg);
    const bend = graph.bends.get(`${a.runId}|${corner}`);
    if (bend !== undefined) found.push({ runId: a.runId, corner, radiusMm: bend.radiusMm });
  }
  return found;
}

export function bendRadiusFindings(electrical: ElectricalSlice, graph: ContainmentGraph, valid: (cable: Cable) => boolean): Finding[] {
  const findings: Finding[] = [];
  for (const id of electrical.cableOrder) {
    const cable = electrical.cables[id];
    const path = electrical.paths[id];
    if (cable === undefined || path === undefined || !valid(cable)) continue;
    const required = cable.bendFactor * cable.odMm;
    for (const bend of bendsOnPath(graph, path.edgeIds))
      if (bend.radiusMm < required)
        findings.push({
          code: 'ELC_BEND_RADIUS',
          severity: 'error',
          message: `cable ${cable.tag} needs a bend radius of ${required} mm (${cable.bendFactor} x OD ${cable.odMm} mm) but ${bend.runId} turns ${bend.corner} has ${bend.radiusMm} mm`,
          ids: [cable.id, bend.runId],
          detail: { requiredMm: required, availableMm: bend.radiusMm, bendFactor: cable.bendFactor, odMm: cable.odMm, corner: bend.corner },
        });
  }
  return findings;
}

interface PullItem {
  readonly pos: number;
  readonly angleDeg: number | null;
}

/** The bends (angle) and pull points (null: a tee / cross inside the run) of a conduit run in order from its start. */
function runItems(graph: ContainmentGraph, runId: string): PullItem[] {
  const geometry = graph.geometry.get(runId);
  const items: PullItem[] = (geometry?.bends ?? []).map((bend) => ({ pos: bend.index, angleDeg: bend.angleDeg }));
  for (const junction of graph.junctions) {
    if (!junction.interior || junction.hostRunId !== runId) continue;
    const length = geometry?.segments[junction.hostLeg]?.lengthMm;
    if (length !== undefined) items.push({ pos: junction.hostLeg + junction.alongMm / length, angleDeg: null });
  }
  return items.sort((x, y) => x.pos - y.pos);
}

/**
 * ELC_CONDUIT_BENDS: the bends a conduit pull passes between pull points. A pull point is a conduit end joined to nothing (or to a tee / cross) and a tee / cross
 * inside a run; the sum walks the runs joined end to end and counts the bends of each run plus the change of direction at each joint.
 */
export function conduitBendFindings(electrical: ElectricalSlice, graph: ContainmentGraph): Finding[] {
  const rule = PULLING_RULES.nec_conduit_bends_deg;
  const findings: Finding[] = [];
  const visited = new Set<string>();
  const emit = (totalDeg: number, runIds: readonly string[]): void => {
    if (totalDeg > rule.value + 1e-9)
      findings.push({
        code: 'ELC_CONDUIT_BENDS',
        severity: 'error',
        message: `conduit run(s) ${runIds.join(' + ')} have ${+totalDeg.toFixed(3)} degrees of bends between pull points, limit ${rule.value} degrees`,
        ids: [...runIds],
        rule: { id: 'nec_conduit_bends_deg', source: rule.source, grade: rule.grade },
        detail: { totalDeg, limitDeg: rule.value },
      });
  };
  const conduitPartner = (runId: string, end: 'start' | 'end'): { runId: string; end: 'start' | 'end'; turnDeg: number } | undefined => {
    const partner = graph.partners.get(`${runId}|${end}`);
    return partner !== undefined && electrical.runs[partner.runId]?.type === 'conduit' ? partner : undefined;
  };
  const walk = (firstRun: string, firstEnd: 'start' | 'end'): void => {
    let [runId, from, total, ids] = [firstRun, firstEnd, 0, [firstRun]] as [string, 'start' | 'end', number, string[]];
    for (;;) {
      visited.add(runId);
      const items = runItems(graph, runId);
      for (const item of from === 'start' ? items : [...items].reverse()) {
        if (item.angleDeg === null) {
          emit(total, ids);
          [total, ids] = [0, [runId]];
        } else total += item.angleDeg;
      }
      const partner = conduitPartner(runId, from === 'start' ? 'end' : 'start');
      if (partner === undefined || visited.has(partner.runId)) return emit(total, ids);
      total += partner.turnDeg;
      ids = [...ids, partner.runId];
      [runId, from] = [partner.runId, partner.end];
    }
  };
  const conduits = [...graph.geometry.keys()].filter((id) => electrical.runs[id]?.type === 'conduit');
  for (const runId of conduits)
    for (const end of ['start', 'end'] as const) if (!visited.has(runId) && conduitPartner(runId, end) === undefined) walk(runId, end);
  for (const runId of conduits) if (!visited.has(runId)) walk(runId, 'start');
  return findings;
}
