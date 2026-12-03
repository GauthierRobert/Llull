/**
 * Integrity findings (FR-S3P-28, TR-S3P-11): every cross-reference of `doc.plant`, the hosted building elements and `doc.systems.coordination`, checked
 * against what exists. A finding with an `action` can be repaired by `repair_integrity`; the others are reported only.
 */

import { getBuilding, hostOf } from '@aec/building/model';
import { getPlantData, own, providerIdOf, targetKey } from '@aec/plant/data/model';
import { elementOf, foreignTagHolders, getProvider } from '@aec/plant/data/providers';
import { duplicateTags, objectRegistry } from '@aec/plant/data/registry';
import { getPiping } from '@aec/plant/piping/model';
import type { PortRef } from '@aec/plant/types';
import type { CadDocument } from '@core/model/types';
import { getCoordination, ownershipOf } from '../model';
import { objectExists } from '../resolve';
import { providerFindings } from './providers';

export const INTEGRITY_CODES = [
  'INT_DANGLING_PORT',
  'INT_DANGLING_HOST',
  'INT_ORPHAN_TAG',
  'INT_DUPLICATE_TAG',
  'INT_REPLAY_DIFF',
] as const;
export type IntegrityCode = (typeof INTEGRITY_CODES)[number];

/** A repair `repair_integrity` can make; `kind` is the action name the `actions` filter takes. */
export type RepairAction =
  | { readonly kind: 'clear_run_end_ref'; readonly runId: string; readonly end: 'start' | 'end' }
  | { readonly kind: 'relink_plant_object'; readonly objectId: string; readonly provider: string; readonly targetId: string }
  | { readonly kind: 'remove_plant_object'; readonly objectId: string }
  | { readonly kind: 'clear_line_link'; readonly objectId: string }
  | { readonly kind: 'clear_support_member'; readonly elementId: string }
  | { readonly kind: 'remove_building_element'; readonly elementId: string }
  | { readonly kind: 'remove_status'; readonly objectId: string }
  | { readonly kind: 'remove_owner'; readonly objectId: string };

export const REPAIR_KINDS: readonly RepairAction['kind'][] = [
  'clear_run_end_ref',
  'relink_plant_object',
  'remove_plant_object',
  'clear_line_link',
  'clear_support_member',
  'remove_building_element',
  'remove_status',
  'remove_owner',
];

export interface IntegrityFinding {
  readonly code: IntegrityCode;
  readonly objectIds: readonly string[];
  readonly message: string;
  readonly action?: RepairAction;
}

function portMissing(doc: CadDocument, ref: PortRef): string | null {
  const piping = getPiping(doc);
  if (ref.kind === 'tieIn') return own(piping.tieIns, ref.id) === undefined ? `tie-in ${ref.id} does not exist` : null;
  if (ref.kind === 'runEnd') return own(piping.runs, ref.runId) === undefined ? `run ${ref.runId} does not exist` : null;
  if (ref.kind === 'branch') {
    const header = own(piping.runs, ref.runId);
    return header?.branches?.some((branch) => branch.id === ref.branchId) === true
      ? null
      : `branch ${ref.branchId} of run ${ref.runId} does not exist`;
  }
  const equipment = own(getBuilding(doc).elements, ref.equipmentId);
  if (equipment?.category !== 'equipment') return `equipment ${ref.equipmentId} does not exist`;
  return equipment.plant?.nozzles.some((nozzle) => nozzle.mark === ref.nozzleId) === true
    ? null
    : `equipment ${ref.equipmentId} has no nozzle ${ref.nozzleId}`;
}

function pipingFindings(doc: CadDocument): IntegrityFinding[] {
  const piping = getPiping(doc);
  const found: IntegrityFinding[] = [];
  for (const runId of piping.runOrder) {
    const run = piping.runs[runId];
    if (run === undefined) continue;
    if (own(piping.lines, run.lineId) === undefined)
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [runId],
        message: `run ${runId} belongs to line ${run.lineId}, which does not exist (delete_pipe_run removes it)`,
      });
    for (const end of ['start', 'end'] as const) {
      const ref = run[end].ref;
      const missing = ref === undefined ? null : portMissing(doc, ref);
      if (missing !== null)
        found.push({
          code: 'INT_DANGLING_PORT',
          objectIds: [runId],
          message: `run ${runId} ${end} is connected to a port that is gone: ${missing}`,
          action: { kind: 'clear_run_end_ref', runId, end },
        });
    }
  }
  return found;
}

function plantFindings(doc: CadDocument): IntegrityFinding[] {
  const data = getPlantData(doc);
  const found: IntegrityFinding[] = [];
  for (const id of data.objectOrder) {
    const object = data.objects[id];
    if (object === undefined) continue;
    const provider = providerIdOf(object.target);
    if (provider !== null && getProvider(provider) !== undefined && elementOf(doc, object.target) === null) {
      const holders = foreignTagHolders(doc, object.tag).filter((holder) => holder.provider === provider);
      const only = holders.length === 1 ? holders[0] : undefined;
      found.push({
        code: 'INT_ORPHAN_TAG',
        objectIds: [id],
        message: `tag ${object.tag} (${id}) stands for ${targetKey(object.target) ?? provider}, which does not exist`,
        action:
          only === undefined
            ? { kind: 'remove_plant_object', objectId: id }
            : { kind: 'relink_plant_object', objectId: id, provider, targetId: only.element.id },
      });
    }
    if (object.lineId !== undefined && own(data.objects, object.lineId) === undefined)
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [id],
        message: `${object.tag} (${id}) names line object ${object.lineId}, which does not exist`,
        action: { kind: 'clear_line_link', objectId: id },
      });
  }
  for (const group of duplicateTags(data, objectRegistry(data)))
    found.push({
      code: 'INT_DUPLICATE_TAG',
      objectIds: group.ids,
      message: `tag ${group.tag} is held by ${group.ids.length} objects: ${group.ids.join(', ')}`,
    });
  return found;
}

function buildingFindings(doc: CadDocument): IntegrityFinding[] {
  const building = getBuilding(doc);
  const piping = getPiping(doc);
  const found: IntegrityFinding[] = [];
  for (const id of building.elementOrder) {
    const element = building.elements[id];
    if (element === undefined) continue;
    const host = hostOf(element);
    if (
      host !== null &&
      own(building.elements, host) === undefined &&
      !(element.category === 'pipeSupport' && own(piping.runs, host) !== undefined)
    )
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [id],
        message: `${element.category} ${id} is hosted by ${host}, which does not exist`,
        action: { kind: 'remove_building_element', elementId: id },
      });
    if (element.category === 'pipeSupport' && element.memberId !== null && own(building.elements, element.memberId) === undefined)
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [id],
        message: `pipe support ${id} bears on steel member ${element.memberId}, which does not exist`,
        action: { kind: 'clear_support_member', elementId: id },
      });
  }
  return found;
}

function statusFindings(doc: CadDocument): IntegrityFinding[] {
  return Object.keys(getCoordination(doc).status)
    .filter((id) => !objectExists(doc, id))
    .map((id) => ({
      code: 'INT_DANGLING_HOST' as const,
      objectIds: [id],
      message: `the status of ${id} stays in the document but the object does not exist`,
      action: { kind: 'remove_status' as const, objectId: id },
    }));
}

function ownerFindings(doc: CadDocument): IntegrityFinding[] {
  return Object.keys(ownershipOf(getCoordination(doc)).owners)
    .filter((id) => !objectExists(doc, id))
    .map((id) => ({
      code: 'INT_DANGLING_HOST' as const,
      objectIds: [id],
      message: `the discipline owner of ${id} stays in the document but the object does not exist`,
      action: { kind: 'remove_owner' as const, objectId: id },
    }));
}

/** Provisions and fireproofing records whose host (or, for a provision, service) no longer exists; reported only (the owner commands re-link or remove them). */
function structureFindings(doc: CadDocument): IntegrityFinding[] {
  const elements = getBuilding(doc).elements;
  const found: IntegrityFinding[] = [];
  const slice = doc.systems?.penetrations;
  for (const id of slice?.order ?? []) {
    const provision = slice?.provisions[id];
    if (provision === undefined) continue;
    const sourceExists =
      own(getPiping(doc).runs, provision.sourceId) !== undefined ||
      own(doc.systems?.hvac?.runs ?? {}, provision.sourceId) !== undefined ||
      own(doc.systems?.electrical?.runs ?? {}, provision.sourceId) !== undefined ||
      own(elements, provision.sourceId) !== undefined;
    if (own(elements, provision.hostId) === undefined || !sourceExists)
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [id],
        message: `provision ${id} refers to ${own(elements, provision.hostId) === undefined ? `host ${provision.hostId}` : `service ${provision.sourceId}`}, which does not exist (set_provision_status rejected, or request it again)`,
      });
  }
  const fireproofing = doc.plant?.fireproofing;
  for (const id of fireproofing?.order ?? []) {
    const record = fireproofing?.records[id];
    if (record !== undefined && own(elements, record.hostId) === undefined)
      found.push({
        code: 'INT_DANGLING_HOST',
        objectIds: [id],
        message: `fireproofing ${id} protects ${record.hostId}, which does not exist (remove_fireproofing)`,
      });
  }
  return found;
}

/** Every dangling reference of the document in a deterministic order: piping, plant data, building hosts, statuses, provisions and fireproofing. */
/** Every dangling reference of the document in a deterministic order: piping, plant data, building hosts, statuses, plugin providers. */
export const integrityFindings = (doc: CadDocument): IntegrityFinding[] => [
  ...pipingFindings(doc),
  ...plantFindings(doc),
  ...buildingFindings(doc),
  ...statusFindings(doc),
  ...ownerFindings(doc),
  ...structureFindings(doc),
  ...providerFindings(doc),
];
