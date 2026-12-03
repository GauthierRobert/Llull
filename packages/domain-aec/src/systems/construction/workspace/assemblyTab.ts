/** The `assembly` tab: equipment (a skid holds its child equipment, an equipment its foundation) and the support assemblies with the supports placed from them. */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { getFoundations } from '../../foundations/model';
import { own } from '../../shared/own';
import { getSupports } from '../../supports/model';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

const skidChildren = (element: { plant?: { template: { kind: string; children?: readonly string[] } } }): readonly string[] =>
  element.plant?.template.kind === 'assembly' ? (element.plant.template.children ?? []) : [];

export function assemblyTab(doc: CadDocument, budget: Budget): WorkspaceNode[] {
  const elements = getBuilding(doc).elements;
  const foundations = getFoundations(doc);
  const equipment = Object.values(elements).flatMap((element) => (element.category === 'equipment' ? [element] : []));
  const children = new Set(equipment.flatMap((element) => skidChildren(element)));
  const equipmentNode = (id: string, seen: ReadonlySet<string>): WorkspaceNode | null => {
    const element = own(elements, id);
    if (element?.category !== 'equipment' || seen.has(id)) return null;
    return budget.node(element.id, 'equipment', element.mark, () => {
      const below = nodesOf(budget, skidChildren(element), (child) => equipmentNode(child, new Set([...seen, id])));
      const foundation =
        own(foundations.foundations, id) === undefined ? null : budget.node(`efnd-${id}`, 'foundation', `${element.mark} foundation`);
      return foundation === null ? below : [...below, foundation];
    });
  };
  const tree = nodesOf(
    budget,
    equipment.filter((element) => !children.has(element.id)),
    (element) => equipmentNode(element.id, new Set()),
  );
  const supports = getSupports(doc);
  const assemblies = nodesOf(budget, supports.assemblyOrder, (assemblyId) =>
    budget.node(assemblyId, 'support_assembly', assemblyId, () =>
      nodesOf(
        budget,
        supports.supportOrder.filter((id) => own(supports.supports, id)?.assemblyId === assemblyId),
        (id) => budget.node(id, 'support', own(supports.supports, id)?.mark ?? id),
      ),
    ),
  );
  const trapezes = nodesOf(budget, supports.trapezeOrder, (id) => budget.node(id, 'trapeze', own(supports.trapezes, id)?.mark ?? id));
  return [...tree, ...assemblies, ...trapezes];
}
