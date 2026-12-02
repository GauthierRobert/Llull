/** Linked copies: the signature of a source body, the synchronised replica, and the document extension (validation without cycles, re-synchronisation on change). */

import type { CadDocument } from '@core/model/types';
import type { DocumentExtension } from '@core/plugins/plugin';
import type { EquipmentElement } from '@aec/building/types';
import { isRecord } from '@lib/isRecord';
import { sha256Hex } from '@lib/sha256';
import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { commitBuilding } from '../../building/evaluate/evaluateElements';
import { getBuilding, withElement } from '../../building/model';
import { orderErrors } from '../shared/orderErrors';
import { own, ownValues } from '../shared/own';
import { flipPlant } from './behaviours/equipmentFrame';
import { getCopy, withCopy, type CopyLink } from './model';

export const MAX_LINKS = 20000;

/** Hash of what a replica takes from its source: body, clearance, weight, plant data. */
export const signatureOf = (source: EquipmentElement): string =>
  sha256Hex(
    JSON.stringify({
      size: source.size,
      shape: source.shape ?? null,
      clearance: source.clearance,
      weight: source.weight,
      plant: source.plant ?? null,
    }),
  );

const equipmentAt = (doc: CadDocument, id: string): EquipmentElement | undefined => {
  const element = own(getBuilding(doc).elements, id);
  return element?.category === 'equipment' ? element : undefined;
};

/** The replica with the source body again (its own id, tag, place, level and orientation kept). */
function synchronised(source: EquipmentElement, replica: EquipmentElement, flip: CopyLink['flip']): EquipmentElement {
  const plant = flip === null ? source.plant : flipPlant(source, flip);
  const { plant: _plant, shape: _shape, ...rest } = replica;
  void _plant;
  void _shape;
  return {
    ...rest,
    size: source.size,
    clearance: source.clearance,
    weight: source.weight,
    ...(source.shape === undefined ? {} : { shape: source.shape }),
    ...(plant === undefined ? {} : { plant }),
  };
}

const linkSchema = z.object({
  id: z.string(),
  sourceId: z.string().min(1),
  replicaId: z.string().min(1),
  flip: z.union([z.literal('x'), z.literal('y'), z.null()]),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
const sliceSchema = z.object({
  version: z.literal(1),
  links: z.record(z.string(), linkSchema),
  linkOrder: z.array(z.string()).max(MAX_LINKS),
});

/** Errors of the raw `systems.copy`: shape, order lists, id = replica, one link per replica, no source that is its own replica, no cycle through sources. */
export function copyErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.copy');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const errors = orderErrors('systems.copy', 'link', slice.links, slice.linkOrder);
  for (const [key, link] of Object.entries(slice.links)) {
    if (link.replicaId !== key) errors.push(`systems.copy.links.${key}.replicaId must equal its key`);
    let current: string | undefined = link.sourceId;
    for (let hop = 0; current !== undefined && hop <= slice.linkOrder.length; hop += 1) {
      if (current === link.replicaId) {
        errors.push(`systems.copy.links.${key}: the source chain returns to the replica (a linked copy cannot refer to itself)`);
        break;
      }
      current = Object.hasOwn(slice.links, current) ? slice.links[current]?.sourceId : undefined;
    }
  }
  return errors;
}

/** Re-synchronises replicas whose source changed; drops the link of a deleted source or replica. */
function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  const slice = getCopy(next);
  if (slice.linkOrder.length === 0 || previous.building === next.building) return quiet;
  let doc = next;
  const notes: string[] = [];
  const affected: string[] = [];
  const links: Record<string, CopyLink> = { ...slice.links };
  const dropped = new Set<string>();
  for (const link of ownValues(slice.links, slice.linkOrder)) {
    const source = equipmentAt(doc, link.sourceId);
    const replica = equipmentAt(doc, link.replicaId);
    if (source === undefined || replica === undefined) {
      dropped.add(link.id);
      notes.push(`copy: released the link of ${link.replicaId}, ${source === undefined ? 'its source' : 'it'} no longer exists`);
      continue;
    }
    const signature = signatureOf(source);
    if (signature === link.signature) continue;
    doc = commitBuilding(doc, withElement(getBuilding(doc), synchronised(source, replica, link.flip)), [replica.id], '').document;
    links[link.id] = { ...link, signature };
    notes.push(`copy: ${replica.mark} follows its source ${source.mark}`);
    affected.push(replica.id);
  }
  if (affected.length === 0 && dropped.size === 0) return quiet;
  for (const id of dropped) delete links[id];
  return { document: withCopy(doc, { ...slice, links, linkOrder: slice.linkOrder.filter((id) => !dropped.has(id)) }), notes, affected };
}

export const copyDocument: DocumentExtension = {
  validate: (raw) => copyErrors(isRecord(raw['systems']) ? raw['systems']['copy'] : undefined),
  derivedEntityIds: () => new Set(),
  reconcile,
  restore: (raw) => raw,
};
