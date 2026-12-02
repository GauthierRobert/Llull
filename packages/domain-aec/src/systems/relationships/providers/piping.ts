/** Relationships of piping: a run belongs to its line, ends on nozzles / tie-ins / other runs, carries inline components; a line uses its spec (spec -> line). */

import type { CadDocument } from '@core/model/types';
import type { PortRef } from '@aec/plant/types';
import { getPiping } from '../../../plant/piping/model';
import { ownValues } from '../../shared/own';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';
import { nozzleNodeId } from './equipment';

export const specNodeId = (specId: string): string => `spec:${specId}`;

const targetOf = (ref: PortRef): { id: string; relation: string } =>
  ref.kind === 'nozzle'
    ? { id: nozzleNodeId(ref.equipmentId, ref.nozzleId), relation: 'connectsTo' }
    : ref.kind === 'tieIn'
      ? { id: ref.id, relation: 'connectsTo' }
      : ref.kind === 'runEnd'
        ? { id: ref.runId, relation: 'continuesFrom' }
        : { id: ref.runId, relation: 'branchesFrom' };

function nodes(doc: CadDocument): RelationNode[] {
  const piping = getPiping(doc);
  const out: RelationNode[] = [];
  const specs = new Set<string>();
  for (const line of ownValues(piping.lines, piping.lineOrder)) {
    out.push({ id: line.id, kind: 'line', tag: line.lineNumber });
    specs.add(line.spec);
  }
  for (const spec of specs) out.push({ id: specNodeId(spec), kind: 'pipeSpec', tag: spec });
  for (const id of piping.tieInOrder) {
    const tieIn = piping.tieIns[id];
    if (tieIn !== undefined) out.push({ id, kind: 'tieIn', tag: tieIn.tag });
  }
  for (const run of ownValues(piping.runs, piping.runOrder)) {
    out.push({ id: run.id, kind: 'run' });
    for (const component of run.inline ?? []) out.push({ id: component.id, kind: 'inline', tag: component.tag });
  }
  return out;
}

function edges(doc: CadDocument): RelationEdge[] {
  const piping = getPiping(doc);
  const out: RelationEdge[] = [];
  for (const line of ownValues(piping.lines, piping.lineOrder))
    out.push({ child: line.id, parent: specNodeId(line.spec), relation: 'usesSpec' });
  for (const run of ownValues(piping.runs, piping.runOrder)) {
    out.push({ child: run.id, parent: run.lineId, relation: 'runOfLine' });
    for (const end of [run.start, run.end])
      if (end.ref !== undefined) {
        const target = targetOf(end.ref);
        out.push({ child: run.id, parent: target.id, relation: target.relation });
      }
    for (const component of run.inline ?? []) out.push({ child: component.id, parent: run.id, relation: 'inlineOf' });
  }
  return out;
}

export const pipingRelationships: RelationshipProvider = { name: 'piping', nodes, edges };
