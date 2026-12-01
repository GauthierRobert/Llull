/**
 * Piping route view of the S3D rules (plant 11 S3D, TECHNICAL_SPEC §3.3 `pcfLineViews`): every pipe line `export_pcf` can write (routed, imported, legacy)
 * as the PCF network of its components, the llull catalogue keys of the routed parts, the open ends and the runs that no longer derive. Built from the
 * document the way `export_pcf` builds its sources, without field welds, supports or stress attributes (none of them is mapped).
 * @invariant pure; a line in `view.scope` is selected by its id or its PIPELINE-REFERENCE; no scope selects every line
 */

import type { CadDocument } from '@core/model/types';
import type { S3dRuleView } from '../rules/types';
import { buildGraph, selectRuns } from '../../../piping/graph';
import { getPiping } from '../../../piping/model';
import { networkOpenEnds } from '../../../fabrication/joints';
import { legacyLines, legacyNetwork } from '../../../fabrication/legacyNetwork';
import type { PipeLine } from '../../../types';
import type { NetworkComponent, PipingNetwork } from '../../../fabrication/model';
import { networkOf } from '../../../fabrication/pcf/pcfMap';
import { routeNetwork } from '../../../fabrication/routeNetwork';
import { getFabrication } from '../../../fabrication/state';

export interface PcfLineView {
  /** Line id (routed line id, PCF line number, legacy line number). */
  readonly id: string;
  /** PIPELINE-REFERENCE and file stem. */
  readonly key: string;
  readonly kind: 'route' | 'pcf' | 'legacy';
  readonly spec: string;
  readonly components: readonly NetworkComponent[];
  readonly catalogueKeys: ReadonlyMap<string, string>;
  readonly openEnds: ReadonlyArray<{ readonly partId: string }>;
  /** Runs of the line that no longer derive (`RTE_*`). */
  readonly failures: ReadonlyArray<{
    readonly runId: string;
    readonly code: string;
    readonly message: string;
    readonly ids: readonly string[];
  }>;
}

const cache = new WeakMap<CadDocument, readonly PcfLineView[]>();

function gather(doc: CadDocument): PcfLineView[] {
  const piping = getPiping(doc);
  const lines: PcfLineView[] = [];
  const routed = piping.lineOrder.filter((id) => piping.runOrder.some((runId) => piping.runs[runId]?.lineId === id));
  const selection = selectRuns(doc, routed);
  const graph = buildGraph(doc, selection.graphRuns);
  const routedLines = routed.map((id) => piping.lines[id]).filter((line): line is PipeLine => line !== undefined);
  for (const line of routedLines) {
    const id = line.id;
    const runs = selection.graphRuns.filter((run) => run.lineId === id);
    const { network } = routeNetwork({ line, runs, project: doc.building?.project.name });
    lines.push({
      id,
      key: line.lineNumber,
      kind: 'route',
      spec: line.spec,
      components: network.components,
      catalogueKeys: new Map(runs.flatMap((run) => run.derivation.parts.map((part): [string, string] => [part.id, part.catalogueKey]))),
      openEnds: graph.openEnds.filter((end) => end.lineId === id).map((end) => ({ partId: end.partId })),
      failures: selection.broken
        .filter((entry) => piping.runs[entry.runId]?.lineId === id)
        .map((entry) => ({ runId: entry.runId, code: entry.failure.code, message: entry.failure.message, ids: entry.failure.ids })),
    });
  }
  const stored = getFabrication(doc).pcfLines;
  for (const [id, data] of Object.entries(stored).sort(([first], [second]) => (first < second ? -1 : 1))) {
    const network = networkOf(data);
    lines.push({
      id,
      key: id,
      kind: 'pcf',
      spec: network.attributes['PIPING-SPEC'] ?? '',
      components: network.components,
      catalogueKeys: new Map(),
      openEnds: networkOpenEnds(network).map((end) => ({ partId: end.partId })),
      failures: [],
    });
  }
  const legacy = [...legacyLines(doc).keys()]
    .map((id) => legacyNetwork(doc, id))
    .filter((network): network is PipingNetwork => network !== null);
  for (const network of legacy) {
    const id = network.lineId;
    lines.push({
      id,
      key: id,
      kind: 'legacy',
      spec: network.attributes['PIPING-SPEC'] ?? '',
      components: network.components,
      catalogueKeys: new Map(),
      openEnds: networkOpenEnds(network).map((end) => ({ partId: end.partId })),
      failures: [],
    });
  }
  return lines;
}

/** The lines of the rule view (all, or those of `view.scope`). */
export function pcfLineViews(view: S3dRuleView): readonly PcfLineView[] {
  const all = cache.get(view.doc) ?? gather(view.doc);
  cache.set(view.doc, all);
  const scope = view.scope;
  return scope === undefined ? all : all.filter((line) => scope.has(line.id) || scope.has(line.key));
}
