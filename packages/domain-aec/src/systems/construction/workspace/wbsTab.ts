/** The `wbs` tab: the work-package tree (work area > work package > engineering / installation package); with `includeObjects` each package lists the spaces, systems and objects it names. */

import type { CadDocument } from '@core/model/types';
import { getConstruction, membersOf, packagesOf, type WorkPackage } from '../model';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

export function wbsTab(doc: CadDocument, budget: Budget, includeObjects: boolean): WorkspaceNode[] {
  const packages = packagesOf(getConstruction(doc));
  const ids = new Set(packages.map((pkg) => pkg.id));
  const node = (pkg: WorkPackage, seen: ReadonlySet<string>): WorkspaceNode | null =>
    seen.has(pkg.id)
      ? null
      : budget.node(pkg.id, pkg.kind, pkg.name ?? pkg.id, () => {
          const below = nodesOf(
            budget,
            packages.filter((candidate) => candidate.parentId === pkg.id),
            (child) => node(child, new Set([...seen, pkg.id])),
          );
          const members = membersOf(pkg.members);
          const named = includeObjects
            ? [
                ...nodesOf(budget, members.spaceIds, (id) => budget.node(id, 'space', id)),
                ...nodesOf(budget, members.systems, (id) => budget.node(id, 'system', id)),
                ...nodesOf(budget, members.objectIds, (id) => budget.node(id, 'object', id)),
              ]
            : [];
          return [...below, ...named];
        });
  return nodesOf(
    budget,
    packages.filter((pkg) => pkg.parentId === undefined || !ids.has(pkg.parentId)),
    (pkg) => node(pkg, new Set()),
  );
}
