/** Repairs of integrity findings: each only removes a dangling record or re-links it by tag; nothing is invented. */

import { getBuilding } from '@aec/building/model';
import { regenerateBuilding } from '@aec/building/evaluate/evaluateElements';
import { copyObject, getPlantData, withPlantData, type PlantObject } from '@aec/plant/data/model';
import { getPiping, withPiping } from '@aec/plant/piping/model';
import type { RunEnd } from '@aec/plant/types';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { getCoordination, ownershipOf, withCoordination } from '../model';
import type { RepairAction } from './findings';

/** The text of an action, for the dry run and the summary. */
export function describeAction(action: RepairAction): string {
  switch (action.kind) {
    case 'clear_run_end_ref':
      return `open the ${action.end} of run ${action.runId} (drop the reference to the missing port; its point stays)`;
    case 'relink_plant_object':
      return `re-link plant object ${action.objectId} to ${action.provider} ${action.targetId} (same tag)`;
    case 'remove_plant_object':
      return `remove plant object ${action.objectId} (its model object is gone)`;
    case 'clear_line_link':
      return `clear the line link of plant object ${action.objectId}`;
    case 'clear_support_member':
      return `unattach pipe support ${action.elementId} (its steel member is gone)`;
    case 'remove_building_element':
      return `delete building element ${action.elementId} (its host is gone)`;
    case 'remove_status':
      return `drop the status of ${action.objectId} (the object is gone)`;
    case 'remove_owner':
      return `drop the discipline owner of ${action.objectId} (the object is gone)`;
  }
}

const withoutRef = (end: RunEnd): RunEnd => {
  const { ref: dropped, ...rest } = end;
  return dropped === undefined ? end : rest;
};

function withObject(doc: CadDocument, id: string, change: (object: PlantObject) => PlantObject): CadDocument {
  const data = getPlantData(doc);
  const object = data.objects[id];
  return object === undefined ? doc : withPlantData(doc, { ...data, objects: { ...data.objects, [id]: change(object) } });
}

/** `doc` with `action` made, or the reason it could not be. */
export function applyAction(doc: CadDocument, action: RepairAction, ctx: ExecutionContext | undefined): CadDocument | string {
  switch (action.kind) {
    case 'clear_run_end_ref': {
      const piping = getPiping(doc);
      const run = piping.runs[action.runId];
      if (run === undefined) return `run ${action.runId} is gone`;
      return withPiping(doc, { ...piping, runs: { ...piping.runs, [run.id]: { ...run, [action.end]: withoutRef(run[action.end]) } } });
    }
    case 'relink_plant_object':
      return withObject(doc, action.objectId, (object) => ({
        ...object,
        target:
          action.provider === 'buildingElement'
            ? { kind: 'buildingElement', id: action.targetId }
            : { kind: 'provider', provider: action.provider, id: action.targetId },
      }));
    case 'remove_plant_object': {
      const data = getPlantData(doc);
      const { [action.objectId]: removed, ...objects } = data.objects;
      return removed === undefined
        ? doc
        : withPlantData(doc, { ...data, objects, objectOrder: data.objectOrder.filter((id) => id !== action.objectId) });
    }
    case 'clear_line_link':
      return withObject(doc, action.objectId, (object) => copyObject(object, { lineId: null }));
    case 'clear_support_member': {
      const building = getBuilding(doc);
      const element = building.elements[action.elementId];
      if (element?.category !== 'pipeSupport') return `${action.elementId} is not a pipe support`;
      return regenerateBuilding(doc, { ...building, elements: { ...building.elements, [element.id]: { ...element, memberId: null } } });
    }
    case 'remove_building_element': {
      const result = execute(doc, 'delete_building_element', { elementIds: [action.elementId] }, ctx);
      return result.rejected === true ? result.summary : result.document;
    }
    case 'remove_status': {
      const slice = getCoordination(doc);
      const { [action.objectId]: dropped, ...status } = slice.status;
      return dropped === undefined ? doc : withCoordination(doc, { ...slice, status });
    }
    case 'remove_owner': {
      const slice = getCoordination(doc);
      const record = ownershipOf(slice);
      const { [action.objectId]: dropped, ...owners } = record.owners;
      return dropped === undefined ? doc : withCoordination(doc, { ...slice, ownership: { ...record, owners } });
    }
  }
}
