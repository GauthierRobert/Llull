/**
 * Duct bank way choice for `route_cables` (S3P-ELE-02): every way of a duct bank is one conduit, so same-class cables are spread over the ways of a bank instead of all taking the first one.
 * The cable takes the compatible way with the smallest filled area (ties: the lower way); a way that the cable would push over the NEC conduit limit is skipped while another way still fits.
 * @invariant deterministic in the order the cables are routed (tag order); loads start from the stored paths of the cables that are not re-routed
 */

import { conduitFillLimit } from '../rules/ruleSets';
import type { ContainmentGraph, GraphEdge } from '../graph/containmentGraph';
import type { EdgeChoice } from '../graph/routeCable';
import type { Cable, ElectricalSlice } from '../model';
import { ductBankSection } from '../route/ductBank';

const wayKey = (edge: GraphEdge): string => `${edge.runId}/p${edge.partition}`;
const areaOf = (ods: readonly number[]): number => ods.reduce((sum, od) => sum + od * od, 0);

export interface WayLoads {
  /** The choice for a cable of outside diameter `odMm`, or undefined when the document has no duct bank. */
  choiceFor(odMm: number): EdgeChoice | undefined;
  /** Records the ways a routed cable uses. */
  add(odMm: number, edgeIds: readonly string[]): void;
}

export function wayLoads(electrical: ElectricalSlice, graph: ContainmentGraph, keep: (cable: Cable) => boolean): WayLoads {
  const banks = new Set(electrical.runOrder.filter((id) => electrical.runs[id]?.type === 'duct_bank'));
  const loads = new Map<string, number[]>();
  const add = (odMm: number, edgeIds: readonly string[]): void => {
    for (const key of new Set(
      edgeIds.flatMap((id) =>
        graph.byId.has(id) && banks.has((graph.byId.get(id) as GraphEdge).runId) ? [wayKey(graph.byId.get(id) as GraphEdge)] : [],
      ),
    ))
      loads.set(key, [...(loads.get(key) ?? []), odMm]);
  };
  for (const id of electrical.cableOrder) {
    const cable = electrical.cables[id];
    const path = electrical.paths[id];
    if (cable !== undefined && path !== undefined && keep(cable)) add(cable.odMm, path.edgeIds);
  }
  let version = 0;
  return {
    choiceFor: (odMm) => {
      if (banks.size === 0) return undefined;
      const fits = (edge: GraphEdge): boolean => {
        const run = electrical.runs[edge.runId];
        const spec = run === undefined ? undefined : electrical.specs[run.specId];
        const section = run === undefined || spec === undefined ? null : ductBankSection(spec, run.size);
        if (section === null) return true;
        const ods = [...(loads.get(wayKey(edge)) ?? []), odMm];
        return areaOf(ods) / (section.conduitIdMm * section.conduitIdMm) <= conduitFillLimit(ods.length).limit;
      };
      return {
        allow: (edge) => !banks.has(edge.runId) || fits(edge),
        rank: (edge) => (banks.has(edge.runId) ? areaOf(loads.get(wayKey(edge)) ?? []) : 0),
        salt: `${odMm}#${version}`,
      };
    },
    add: (odMm, edgeIds) => {
      version += 1;
      add(odMm, edgeIds);
    },
  };
}
