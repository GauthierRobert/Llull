/**
 * What an S3D check looks at (plant 11 S3D, TECHNICAL_SPEC §5.1): the model objects of each route, filtered by the hierarchy scope. Read-only projections
 * of `doc.building`, `doc.plant.piping`, `doc.plant.data` and `doc.plant.pid`; nothing here builds or changes a document.
 */

import { getBuilding, orderedElements } from '@aec/building/model';
import type { BuildingElement, EquipmentElement, SteelMemberElement } from '@aec/building/types';
import { allLineIds } from '@aec/plant/fabrication/lineNetwork';
import { getPiping } from '@aec/plant/piping/model';
import { getPid } from '@aec/plant/pid/state';
import { getPlantData } from '@aec/plant/data/model';
import { resolveNode, subtreeIds } from '@aec/plant/data/hierarchy';
import type { CadDocument } from '@core/model/types';
import { S3D_ROUTES, type S3dRoute, type S3dRuleView } from '../rules/types';

/** True when `scope` is absent or holds one of `ids` (a plant object id or the id of the model object it stands for). */
export const inScope = (scope: ReadonlySet<string> | undefined, ...ids: readonly string[]): boolean =>
  scope === undefined || ids.some((id) => scope.has(id));

export const equipmentOf = (doc: CadDocument, scope?: ReadonlySet<string>): EquipmentElement[] =>
  orderedElements(getBuilding(doc)).flatMap((element) => (element.category === 'equipment' && inScope(scope, element.id) ? [element] : []));

export const steelMembersOf = (doc: CadDocument, scope?: ReadonlySet<string>): SteelMemberElement[] =>
  orderedElements(getBuilding(doc)).flatMap((element) => (element.category === 'member' && inScope(scope, element.id) ? [element] : []));

/** Routed lines of 02 RTE (line id, number, spec id) in scope; the scope names the routed line by its id. */
export const routedLinesOf = (doc: CadDocument, scope?: ReadonlySet<string>): { id: string; lineNumber: string; spec: string }[] => {
  const piping = getPiping(doc);
  return piping.lineOrder.flatMap((id) => {
    const line = piping.lines[id];
    return line !== undefined && inScope(scope, id) ? [{ id, lineNumber: line.lineNumber, spec: line.spec }] : [];
  });
};

const anyOf = (element: BuildingElement): boolean => element.category === 'pipe' || element.category === 'pipeSupport';

/** Number of objects each route would export; a route with 0 is not run by default and `S3D_ROUTE_EMPTY` when nothing remains. */
export function routeCounts(doc: CadDocument, scope?: ReadonlySet<string>): Readonly<Record<S3dRoute, number>> {
  const building = orderedElements(getBuilding(doc)).filter((element) => inScope(scope, element.id));
  const piping = getPiping(doc);
  const lineIds = allLineIds(doc).filter((id) => inScope(scope, id));
  const pipingObjects = lineIds.length > 0 ? lineIds.length : building.filter(anyOf).length;
  const runs = piping.runOrder.filter((id) => inScope(scope, id, piping.runs[id]?.lineId ?? ''));
  return {
    reference: building.length + runs.length,
    steel: building.filter((element) => element.category === 'member').length,
    piping: pipingObjects,
    equipment: building.filter((element) => element.category === 'equipment').length,
    pid: scope === undefined ? getPid(doc).itemOrder.length : 0,
  };
}

/** Routes with at least one object, in the canonical order. */
export const routesPresent = (counts: Readonly<Record<S3dRoute, number>>): S3dRoute[] => S3D_ROUTES.filter((route) => counts[route] > 0);

/**
 * Entity / plant object ids under the hierarchy node `reference` (id, code or `S1/P1/U10` path): the plant objects there and the model objects they
 * stand for; null when the node is unknown or ambiguous (`DAT_HIERARCHY_UNKNOWN`).
 */
export function scopeOfNode(doc: CadDocument, reference: string): ReadonlySet<string> | null {
  const data = getPlantData(doc);
  const node = resolveNode(data, reference);
  if (node === null || node === 'ambiguous') return null;
  const nodes = subtreeIds(data, node.id);
  const ids = new Set<string>();
  for (const id of data.objectOrder) {
    const object = data.objects[id];
    if (object === undefined || !nodes.has(object.hierarchyId)) continue;
    ids.add(id);
    if (object.target.kind !== 'reserved') ids.add(object.target.id);
  }
  return ids;
}

/** A rule view over `doc` for the given routes (the S3D slice is read, never written). */
export const ruleViewOf = (doc: CadDocument, routes: readonly S3dRoute[], scope?: ReadonlySet<string>): S3dRuleView => ({
  doc,
  s3d: doc.plant?.s3d ?? null,
  routes,
  ...(scope === undefined ? {} : { scope }),
});
