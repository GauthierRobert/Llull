/** Relationships of equipment: nozzles, service ports and the foundation belong to their equipment; a placement constraint depends on its reference; a skid depends on the equipment it carries. */

import type { CadDocument } from '@core/model/types';
import { elementsOf, getBuilding } from '../../../building/model';
import { getFoundations } from '../../foundations/model';
import { getPlacement } from '../../placement/model';
import { getServicePorts } from '../../ports/model';
import { own, ownValues } from '../../shared/own';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

export const nozzleNodeId = (equipmentId: string, mark: string): string => `${equipmentId}:${mark}`;
export const foundationNodeId = (equipmentId: string): string => `foundation:${equipmentId}`;

function nodes(doc: CadDocument): RelationNode[] {
  const out: RelationNode[] = [];
  const building = getBuilding(doc);
  for (const element of elementsOf(building, 'equipment')) {
    out.push({ id: element.id, kind: 'equipment', tag: element.mark });
    for (const nozzle of element.plant?.nozzles ?? [])
      out.push({ id: nozzleNodeId(element.id, nozzle.mark), kind: 'nozzle', tag: `${element.mark}:${nozzle.mark}` });
  }
  const ports = getServicePorts(doc);
  for (const port of ownValues(ports.ports, ports.order)) {
    const owner = building.elements[port.equipmentId];
    out.push({ id: port.id, kind: 'servicePort', tag: owner === undefined ? undefined : `${owner.mark}:${port.mark}` });
  }
  const foundations = getFoundations(doc);
  for (const record of ownValues(foundations.foundations, foundations.foundationOrder)) {
    const owner = building.elements[record.id];
    out.push({
      id: foundationNodeId(record.id),
      kind: 'equipmentFoundation',
      tag: owner === undefined ? undefined : `${owner.mark} foundation`,
    });
  }
  return out;
}

function edges(doc: CadDocument): RelationEdge[] {
  const out: RelationEdge[] = [];
  const building = getBuilding(doc);
  const byMark = new Map(elementsOf(building, 'equipment').map((element) => [element.mark, element.id]));
  for (const element of elementsOf(building, 'equipment')) {
    for (const nozzle of element.plant?.nozzles ?? [])
      out.push({ child: nozzleNodeId(element.id, nozzle.mark), parent: element.id, relation: 'nozzleOf' });
    const template = element.plant?.template;
    if (template?.kind === 'assembly' && template.type === 'skid')
      for (const child of template.children ?? []) {
        const id = own(building.elements, child) === undefined ? byMark.get(child) : child;
        if (id !== undefined) out.push({ child: element.id, parent: id, relation: 'carries' });
      }
  }
  const ports = getServicePorts(doc);
  for (const port of ownValues(ports.ports, ports.order)) out.push({ child: port.id, parent: port.equipmentId, relation: 'servicePortOf' });
  const foundations = getFoundations(doc);
  for (const record of ownValues(foundations.foundations, foundations.foundationOrder))
    out.push({ child: foundationNodeId(record.id), parent: record.id, relation: 'foundationOf' });
  const placement = getPlacement(doc);
  for (const constraint of ownValues(placement.constraints, placement.constraintOrder)) {
    const reference = constraint.reference;
    if (reference.kind === 'equipment') out.push({ child: constraint.id, parent: reference.equipmentId, relation: 'placedRelativeTo' });
    else if (reference.kind === 'member') out.push({ child: constraint.id, parent: reference.memberId, relation: 'placedRelativeTo' });
    else if (reference.kind === 'port') {
      const service = ownValues(ports.ports, ports.order).find(
        (port) => port.equipmentId === reference.equipmentId && port.mark === reference.mark,
      );
      out.push({
        child: constraint.id,
        parent: service === undefined ? nozzleNodeId(reference.equipmentId, reference.mark) : service.id,
        relation: 'placedRelativeTo',
      });
    }
  }
  return out;
}

export const equipmentRelationships: RelationshipProvider = { name: 'equipment', nodes, edges };
