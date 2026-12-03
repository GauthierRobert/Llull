/** Fill checks (TR-ELC-05): conduit area percent (NEC Ch.9 Table 1, rule set) and tray fill against the spec's project limit. */

import { conduitFillLimit } from '../rules/ruleSets';
import type { ContainmentGraph } from '../graph/containmentGraph';
import { ductBankSection } from '../route/ductBank';
import { legSections } from '../route/legSections';
import { partitionWidths } from '../graph/containmentGraph';
import type { Cable, ElectricalSlice } from '../model';
import type { Finding } from './finding';

const area = (odMm: number): number => (Math.PI * odMm * odMm) / 4;

/** Σ π d² / 4 over the cables divided by the usable tray area width x loading depth (all mm). */
export const trayFill = (cableOdsMm: readonly number[], widthMm: number, loadingDepthMm: number): number =>
  cableOdsMm.reduce((sum, od) => sum + area(od), 0) / (widthMm * loadingDepthMm);

/** Σ d² / D² over the cables for a conduit of inner diameter D: the same ratio as cable area over conduit area. */
export const conduitFill = (cableOdsMm: readonly number[], innerDiameterMm: number): number =>
  cableOdsMm.reduce((sum, od) => sum + od * od, 0) / (innerDiameterMm * innerDiameterMm);

/** The cables on every edge, from the stored paths of the cables whose path is still valid. */
export function cablesByEdge(electrical: ElectricalSlice, valid: (cable: Cable) => boolean): Map<string, Cable[]> {
  const byEdge = new Map<string, Cable[]>();
  for (const id of electrical.cableOrder) {
    const cable = electrical.cables[id];
    const path = electrical.paths[id];
    if (cable === undefined || path === undefined || !valid(cable)) continue;
    for (const edgeId of new Set(path.edgeIds)) byEdge.set(edgeId, [...(byEdge.get(edgeId) ?? []), cable]);
  }
  return byEdge;
}

/** Tray and conduit fill findings, one per overfull edge; a tray edge whose spec has no fill limit is ELC_SPEC_UNVERIFIED (reported once per spec). */
export function fillFindings(electrical: ElectricalSlice, graph: ContainmentGraph, byEdge: ReadonlyMap<string, Cable[]>): Finding[] {
  const findings: Finding[] = [];
  const unverified = new Set<string>();
  for (const edge of graph.edges) {
    const cables = byEdge.get(edge.id);
    const run = electrical.runs[edge.runId];
    const spec = run === undefined ? undefined : electrical.specs[run.specId];
    if (cables === undefined || run === undefined || spec === undefined) continue;
    const ods = cables.map((cable) => cable.odMm);
    const ids = [edge.runId, ...cables.map((cable) => cable.id)];
    if (run.type === 'conduit' || run.type === 'duct_bank') {
      const sizeKey = legSections(run)[edge.leg]?.size ?? run.size;
      const inner =
        run.type === 'duct_bank'
          ? ductBankSection(spec, sizeKey)?.conduitIdMm
          : spec.conduitSizes.find((size) => size.size === sizeKey)?.innerDiameterMm;
      if (inner === undefined) continue;
      const fill = conduitFill(ods, inner);
      const rule = conduitFillLimit(cables.length);
      if (fill > rule.limit)
        findings.push({
          code: 'ELC_CONDUIT_FILL',
          severity: 'error',
          message: `${run.type === 'duct_bank' ? 'duct bank way' : 'conduit'} ${edge.id} is ${+(fill * 100).toFixed(2)} % full with ${cables.length} cable(s), limit ${rule.limit * 100} % (${rule.ruleId})`,
          ids,
          rule: { id: rule.ruleId, source: rule.source, grade: rule.grade },
          detail: { fill, limit: rule.limit, cables: cables.length, innerDiameterMm: inner },
        });
      continue;
    }
    const capacityWidth = partitionWidths(run, edge.leg)[edge.partition] ?? 0;
    const depth = run.type === 'reservation' ? run.heightMm : spec.loadingDepthMm;
    if (depth === undefined) continue;
    if (spec.fillLimit === undefined) {
      if (!unverified.has(`${spec.id}|fill`)) {
        unverified.add(`${spec.id}|fill`);
        findings.push({
          code: 'ELC_SPEC_UNVERIFIED',
          severity: 'warning',
          message: `spec ${spec.id} has no tray fill limit (fillLimit with a source): the fill of ${edge.id} cannot be judged`,
          ids: [spec.id, edge.runId],
          detail: { specId: spec.id, missing: 'fillLimit', fill: trayFill(ods, capacityWidth, depth) },
        });
      }
      continue;
    }
    const fill = trayFill(ods, capacityWidth, depth);
    if (fill > spec.fillLimit)
      findings.push({
        code: 'ELC_TRAY_FILL',
        severity: 'error',
        message: `${run.type} ${edge.id} is ${+(fill * 100).toFixed(2)} % full (${cables.length} cable(s), ${capacityWidth} x ${depth} mm), limit ${spec.fillLimit * 100} % (${spec.fillLimitSource ?? 'spec'})`,
        ids,
        rule: { id: `${spec.id}.fillLimit`, source: spec.fillLimitSource ?? 'spec', grade: 'project' },
        detail: { fill, limit: spec.fillLimit, cables: cables.length, widthMm: capacityWidth, loadingDepthMm: depth },
      });
  }
  return findings;
}
