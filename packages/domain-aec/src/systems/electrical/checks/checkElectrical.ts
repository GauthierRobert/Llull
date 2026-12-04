/** `check_electrical` (ELC §4, §6): fill, bend radius, conduit bends, separation, unrouted cables, broken paths and unverified specs of the document. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { acceptsClass, FILL_RULES, PULLING_RULES, SEPARATION_DEFAULT_MATRIX } from '../rules/ruleSets';
import { buildGraph, type ContainmentGraph } from '../graph/containmentGraph';
import { getElectrical, type Cable, type ElectricalSlice } from '../model';
import { junctionProblem } from '../graph/junctionFittings';
import { instrumentEndFindings } from './instrumentEnds';
import { openEndFindings } from './openEnds';
import { bendRadiusFindings, conduitBendFindings } from './bends';
import { cablesByEdge, fillFindings } from './fill';
import { reservationFindings } from './reservations';
import type { Finding } from './finding';

/** Why the stored path of `cable` no longer fits the containment, or undefined. */
export function pathProblem(electrical: ElectricalSlice, graph: ContainmentGraph, cable: Cable): string | undefined {
  const path = electrical.paths[cable.id];
  if (path === undefined) return undefined;
  const missing = path.edgeIds.filter((id) => !graph.byId.has(id));
  return missing.length === 0
    ? undefined
    : `edge(s) ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' ...' : ''} no longer exist in the containment`;
}

/** All findings of the slice, in a stable order (by check, then by document order). */
export function electricalFindings(doc: CadDocument, electrical: ElectricalSlice, graph: ContainmentGraph): Finding[] {
  const findings: Finding[] = [];
  for (const junction of graph.junctions) {
    const problem = junctionProblem(electrical, junction);
    if (problem !== null)
      findings.push({
        code: 'ELC_NO_FITTING',
        severity: 'error',
        message: problem,
        ids: [...junction.runIds],
        detail: { kind: junction.kind },
      });
  }
  const cables = electrical.cableOrder.map((id) => electrical.cables[id] as Cable);
  const broken = new Set<string>();
  for (const [runId, reason] of graph.broken)
    findings.push({
      code: reason.split(':')[0] ?? 'ELC_ROUTE_INVALID',
      severity: 'error',
      message: `run ${runId} does not derive: ${reason}`,
      ids: [runId],
      detail: { reason },
    });
  for (const cable of cables) {
    const path = electrical.paths[cable.id];
    if (path === undefined) {
      findings.push({
        code: 'ELC_UNROUTED',
        severity: 'error',
        message: `cable ${cable.tag} has no route: run route_cables`,
        ids: [cable.id],
        detail: { tag: cable.tag },
      });
      continue;
    }
    const problem = pathProblem(electrical, graph, cable);
    if (problem !== undefined) {
      broken.add(cable.id);
      findings.push({
        code: 'ELC_ROUTE_BROKEN',
        severity: 'error',
        message: `cable ${cable.tag}: stored route is broken: ${problem}`,
        ids: [cable.id],
        detail: { tag: cable.tag, reason: problem },
      });
      continue;
    }
    for (const edgeId of path.edgeIds) {
      const edge = graph.byId.get(edgeId);
      if (edge !== undefined && !acceptsClass(edge.class, cable.segregation))
        findings.push({
          code: 'ELC_SEPARATION',
          severity: 'error',
          message: `cable ${cable.tag} (${cable.segregation}) runs in ${edgeId} of class ${edge.class}`,
          ids: [cable.id, edge.runId],
          rule: { id: SEPARATION_DEFAULT_MATRIX.id, source: SEPARATION_DEFAULT_MATRIX.source, grade: SEPARATION_DEFAULT_MATRIX.grade },
          detail: { cableClass: cable.segregation, edgeClass: edge.class },
        });
    }
  }
  const valid = (cable: Cable): boolean => electrical.paths[cable.id] !== undefined && !broken.has(cable.id);
  const byEdge = cablesByEdge(electrical, valid);
  appendAll(findings, fillFindings(electrical, graph, byEdge));
  appendAll(findings, reservationFindings(electrical, graph, byEdge));
  appendAll(findings, bendRadiusFindings(electrical, graph, valid));
  appendAll(findings, conduitBendFindings(electrical, graph));
  appendAll(findings, openEndFindings(doc, electrical, graph));
  appendAll(findings, instrumentEndFindings(doc, electrical));
  for (const specId of electrical.specOrder) {
    const spec = electrical.specs[specId];
    if (spec?.status === 'draft' && electrical.runOrder.some((id) => electrical.runs[id]?.specId === specId))
      findings.push({
        code: 'ELC_SPEC_UNVERIFIED',
        severity: 'warning',
        message: `spec ${specId} is a draft: approve_containment_spec after review`,
        ids: [specId],
        detail: { specId, missing: 'approval' },
      });
  }
  return findings;
}

/**
 * @invariant pure query; limits come from the bundled rule sets (conduit, NEC bends) or the spec (tray fill limit, project data): a missing limit is ELC_SPEC_UNVERIFIED, never a default
 * @failure none: an empty document has no findings
 */
export const checkElectrical = defineCommand({
  name: 'check_electrical',
  description:
    'Check the electrical containment and cabling: ELC_TRAY_FILL (sum of pi d^2/4 over width x loading depth per partition vs the spec fill limit), ELC_CONDUIT_FILL (per conduit and per duct bank way; NEC Ch.9 Table 1: ' +
    `${FILL_RULES.nec_conduit_one_conductor.value} / ${FILL_RULES.nec_conduit_two_conductors.value} / ${FILL_RULES.nec_conduit_over_two.value}), ` +
    'ELC_BEND_RADIUS (bendFactor x OD against every containment bend the cable passes), ELC_CONDUIT_BENDS (more than ' +
    `${PULLING_RULES.nec_conduit_bends_deg.value} degrees between pull points: bends of the runs joined end to end plus the change of direction at each joint), ` +
    'ELC_SEPARATION (a cable in a run of another class; a duct bank way or reservation partition has its own class), ELC_RESERVATION_UNDESIGNED (warning: a reservation carries cables but no tray is designed in it), ' +
    'ELC_UNROUTED (no stored path), ELC_OPEN_END (a run end connected to no run and not above equipment; warning), ELC_NO_FITTING (a tee / cross / reducer the host spec lacks, or runs that meet at an angle), ELC_ROUTE_BROKEN (a containment edit removed an edge of a stored path), ELC_SPEC_UNVERIFIED (draft spec or no fill limit), ELC_INSTRUMENT_END (warning: an instrument on a cable end whose equipment differs, e.g. after a tag rename). ' +
    'data = { findings: [{ code, severity, message, ids, rule?, detail }], counts: { total, byCode } }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult => {
    const electrical = getElectrical(doc);
    const findings = electricalFindings(doc, electrical, buildGraph(electrical));
    const byCode: Record<string, number> = {};
    for (const finding of findings) byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
    const errors = findings.filter((finding) => finding.severity === 'error').length;
    return {
      document: doc,
      summary:
        findings.length === 0
          ? `Electrical check: no findings (${electrical.runOrder.length} run(s), ${electrical.cableOrder.length} cable(s)).`
          : `Electrical check: ${errors} error(s), ${findings.length - errors} warning(s): ${Object.entries(byCode)
              .map(([code, count]) => `${code} x${count}`)
              .join(', ')}.`,
      affected: [],
      data: { findings, counts: { total: findings.length, errors, byCode } },
    };
  },
});
