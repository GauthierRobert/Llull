/** Document extension of the skid children (S3P-M8): children are element ids, so a rename keeps them; deleting a child drops it from its skid; one child, one skid. */

import type { CadDocument } from '@core/model/types';
import type { DocumentExtension } from '@core/plugins/plugin';
import type { EquipmentElement } from '@aec/building/types';
import { isRecord } from '@lib/isRecord';
import { getBuilding, withElement } from '../../building/model';

const skidChildrenOf = (element: unknown): readonly string[] | null => {
  if (!isRecord(element) || element['category'] !== 'equipment' || !isRecord(element['plant'])) return null;
  const template = element['plant']['template'];
  return isRecord(template) && template['kind'] === 'assembly' && template['type'] === 'skid' && Array.isArray(template['children'])
    ? template['children'].filter((id): id is string => typeof id === 'string')
    : null;
};

/** Errors of the raw building: an element id listed as child of two skids. */
function validate(raw: Record<string, unknown>): string[] {
  const building = raw['building'];
  const elements = isRecord(building) && isRecord(building['elements']) ? building['elements'] : {};
  const owner = new Map<string, string>();
  const errors: string[] = [];
  for (const [key, element] of Object.entries(elements)) {
    for (const child of skidChildrenOf(element) ?? []) {
      const other = owner.get(child);
      if (other !== undefined) errors.push(`building element ${key}: plant.template.children: ${child} is already on skid ${other}`);
      else owner.set(child, key);
    }
  }
  return errors;
}

function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  const [before, after] = [previous.building?.elements, next.building?.elements];
  if (before === after || after === undefined) return quiet;
  let building = getBuilding(next);
  const notes: string[] = [];
  const affected: string[] = [];
  for (const element of Object.values(after)) {
    const children = skidChildrenOf(element);
    if (children === null || element.category !== 'equipment' || element.plant === undefined) continue;
    const kept = children.filter((id) => Object.hasOwn(after, id) && after[id]?.category === 'equipment');
    if (kept.length === children.length) continue;
    const template = element.plant.template;
    if (template.kind !== 'assembly') continue;
    const updated: EquipmentElement = { ...element, plant: { ...element.plant, template: { ...template, children: kept } } };
    building = withElement(building, updated);
    notes.push(`skid ${element.mark}: dropped ${children.length - kept.length} deleted child equipment`);
    affected.push(element.id);
  }
  return affected.length === 0 ? quiet : { document: { ...next, building }, notes, affected };
}

export const skidChildrenDocument: DocumentExtension = { validate, derivedEntityIds: () => new Set(), restore: (raw) => raw, reconcile };
