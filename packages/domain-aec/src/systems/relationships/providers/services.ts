/** Relationships of HVAC and electrical services: duct and containment runs start / end on equipment service ports, ducts belong to a system, cables are routed in runs. */

import type { CadDocument } from '@core/model/types';
import { elementsOf, getBuilding } from '../../../building/model';
import { getElectrical } from '../../electrical/model';
import { getHvac } from '../../hvac/model';
import { getServicePorts, resolveServicePort } from '../../ports/model';
import { own, ownValues } from '../../shared/own';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

/** The record id of the service port `portId` names (a record id or the public `<tag>:<mark>`), or undefined. */
function portRecord(doc: CadDocument, portId: string): string | undefined {
  return own(getServicePorts(doc).ports, portId)?.id ?? resolveServicePort(doc, portId)?.recordId;
}

function nodes(doc: CadDocument): RelationNode[] {
  const hvac = getHvac(doc);
  const electrical = getElectrical(doc);
  return [
    ...ownValues(hvac.systems, hvac.systemOrder).map((system) => ({ id: system.id, kind: 'hvacSystem', tag: system.name })),
    ...ownValues(hvac.runs, hvac.runOrder).map((run) => ({ id: run.id, kind: 'ductRun' })),
    ...ownValues(hvac.terminals, hvac.terminalOrder).map((terminal) => ({ id: terminal.id, kind: 'airTerminal' })),
    ...ownValues(hvac.components, hvac.componentOrder).map((component) => ({ id: component.id, kind: 'ductComponent' })),
    ...ownValues(electrical.runs, electrical.runOrder).map((run) => ({ id: run.id, kind: 'containmentRun' })),
    ...ownValues(electrical.cables, electrical.cableOrder).map((cable) => ({ id: cable.id, kind: 'cable', tag: cable.tag })),
  ];
}

function edges(doc: CadDocument): RelationEdge[] {
  const out: RelationEdge[] = [];
  const hvac = getHvac(doc);
  for (const run of ownValues(hvac.runs, hvac.runOrder)) {
    out.push({ child: run.id, parent: run.systemId, relation: 'inSystem' });
    if (run.from.kind === 'port') {
      const port = portRecord(doc, run.from.portId);
      if (port !== undefined) out.push({ child: run.id, parent: port, relation: 'connectsTo' });
    } else if (run.from.kind === 'run') out.push({ child: run.id, parent: run.from.runId, relation: 'branchesFrom' });
    const end = run.toPortId === undefined ? undefined : portRecord(doc, run.toPortId);
    if (end !== undefined) out.push({ child: run.id, parent: end, relation: 'connectsTo' });
  }
  for (const terminal of ownValues(hvac.terminals, hvac.terminalOrder)) {
    out.push({ child: terminal.id, parent: terminal.runId, relation: 'onRun' });
    if (terminal.spaceId !== undefined) out.push({ child: terminal.id, parent: terminal.spaceId, relation: 'servesSpace' });
  }
  for (const component of ownValues(hvac.components, hvac.componentOrder))
    out.push({ child: component.id, parent: component.runId, relation: 'onRun' });
  const electrical = getElectrical(doc);
  const equipment = new Map(elementsOf(getBuilding(doc), 'equipment').map((element) => [element.mark, element.id]));
  for (const run of ownValues(electrical.runs, electrical.runOrder)) {
    for (const portId of [run.fromPortId, run.toPortId])
      if (portId !== undefined) out.push({ child: run.id, parent: portId, relation: 'connectsTo' });
    if (run.tierOf !== undefined) out.push({ child: run.id, parent: run.tierOf, relation: 'tierOf' });
  }
  for (const cable of ownValues(electrical.cables, electrical.cableOrder)) {
    for (const end of [cable.from, cable.to]) {
      const id = end.equipment === undefined ? undefined : equipment.get(end.equipment);
      if (id !== undefined) out.push({ child: cable.id, parent: id, relation: 'terminatesAt' });
    }
    for (const runId of own(electrical.paths, cable.id)?.runIds ?? []) out.push({ child: cable.id, parent: runId, relation: 'routedIn' });
  }
  return out;
}

export const servicesRelationships: RelationshipProvider = { name: 'services', nodes, edges };
