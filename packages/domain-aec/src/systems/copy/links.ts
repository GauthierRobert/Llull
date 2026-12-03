/** Linked copies: validation (no cycles), re-synchronisation of replicas through the `link` support of each copy behaviour, and the guard that keeps a replica's connected port from being deleted through its source. */

import type { CadDocument } from '@core/model/types';
import type { DerivationGuard, GuardRefusal } from '@core/commands/derivation';
import { commandError } from '@core/commands/noop';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { orderErrors } from '../shared/orderErrors';
import { own, ownValues } from '../shared/own';
import { getCopy, withCopy, type CopyLink } from './model';
import { copyBehaviour } from './registry';
import { transformOf } from './transform';

export const MAX_LINKS = 20000;

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const transformSchema = z.union([
  z.object({ kind: z.literal('copy'), offset: vec3, rotation: finite, origin: vec3 }),
  z.object({ kind: z.literal('mirror'), point: vec3, normal: vec3 }),
]);
const linkSchema = z.object({
  id: z.string(),
  kind: z.string().min(1).max(40),
  transform: transformSchema,
  sourceId: z.string().min(1),
  replicaId: z.string().min(1),
  flip: z.union([z.literal('x'), z.literal('y'), z.null()]),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
  pending: z.literal(true).optional(),
});
const sliceSchema = z.object({
  version: z.literal(1),
  links: z.record(z.string(), linkSchema),
  linkOrder: z.array(z.string()).max(MAX_LINKS),
});

/** Errors of the raw `systems.copy`: shape, order lists, id = replica, a mirror normal that is not zero, no source chain that returns to its replica (a linked copy cannot refer to itself). */
export function copyErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.copy');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const errors = orderErrors('systems.copy', 'link', slice.links, slice.linkOrder);
  for (const [key, link] of Object.entries(slice.links)) {
    if (link.replicaId !== key) errors.push(`systems.copy.links.${key}.replicaId must equal its key`);
    if (link.transform.kind === 'mirror' && Math.hypot(link.transform.normal[0], link.transform.normal[1], link.transform.normal[2]) < 1e-9)
      errors.push(`systems.copy.links.${key}.transform.normal must not be zero`);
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

/**
 * Re-synchronises replicas whose source changed; drops the link of a deleted source or replica. `early` links (equipment) run before piping / ports / placement so the runs on a replica's
 * nozzles follow it like the source's; the others (runs, supports) run after them, on the already stretched sources.
 */
const reconcileLinks =
  (early: boolean) =>
  (previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } =>
    reconcile(previous, next, early);

function reconcile(
  previous: CadDocument,
  next: CadDocument,
  early: boolean,
): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  const slice = getCopy(next);
  if (slice.linkOrder.length === 0) return quiet;
  const inputs = (doc: CadDocument): readonly unknown[] => [doc.building, doc.plant?.piping, doc.systems?.supports];
  if (inputs(previous).every((value, index) => value === inputs(next)[index])) return quiet;
  let doc = next;
  const notes: string[] = [];
  const affected: string[] = [];
  const links: Record<string, CopyLink> = { ...slice.links };
  const dropped = new Set<string>();
  const done = new Set<string>();
  // a replica run can host a branch whose replica comes earlier in the order: rounds repeat until nothing moves, one per link at most
  for (let round = 0; round <= slice.linkOrder.length; round += 1) {
    let moved = false;
    for (const link of ownValues(slice.links, slice.linkOrder)) {
      if ((link.kind === 'equipment') !== early || dropped.has(link.id)) continue;
      const support = copyBehaviour(link.kind)?.link;
      if (support === undefined || !support.exists(doc, link.sourceId) || !support.exists(doc, link.replicaId)) {
        dropped.add(link.id);
        notes.push(`copy: released the link of ${link.replicaId}, its source or it no longer exists`);
        continue;
      }
      const current = links[link.id] as CopyLink;
      const signature = support.signature(doc, link.sourceId);
      if (signature === undefined || (signature === current.signature && current.pending !== true)) continue;
      const synced = support.resync(doc, link.sourceId, link.replicaId, transformOf(link.transform), link.flip);
      if (synced === undefined) {
        // anchors that do not move with the source (a run end on the replica's own equipment): pending until they agree
        if (current.pending !== true) {
          links[link.id] = { ...current, pending: true };
          notes.push(
            `copy: ${link.replicaId} cannot follow ${link.sourceId}: its ends sit on ports that are not where the source's route, transformed, ends; it stays pending`,
          );
          affected.push(link.replicaId);
          moved = true;
        }
        continue;
      }
      const { pending: _pending, ...settled } = current;
      void _pending;
      doc = synced;
      links[link.id] = { ...settled, signature };
      if (!done.has(link.id)) notes.push(`copy: ${link.replicaId} follows its source ${link.sourceId}`);
      done.add(link.id);
      if (!affected.includes(link.replicaId)) affected.push(link.replicaId);
      moved = true;
    }
    if (!moved) break;
  }
  if (affected.length === 0 && dropped.size === 0) return quiet;
  for (const id of dropped) delete links[id];
  return { document: withCopy(doc, { ...slice, links, linkOrder: slice.linkOrder.filter((id) => !dropped.has(id)) }), notes, affected };
}

export const copyDocument: DocumentExtension = {
  validate: (raw) => copyErrors(isRecord(raw['systems']) ? raw['systems']['copy'] : undefined),
  derivedEntityIds: () => new Set(),
  reconcile: reconcileLinks(true),
  restore: (raw) => raw,
};

/** The second half of the link reconcile, installed after the supports plugin (runs and supports follow their sources once piping and supports have settled). */
export const copyLateDocument: DocumentExtension = {
  validate: () => [],
  derivedEntityIds: () => new Set(),
  reconcile: reconcileLinks(false),
  restore: (raw) => raw,
};

const refusal = (replica: string, mark: string, run: string): GuardRefusal => ({
  reason: `EQP_PORT_CONNECTED — deleting this nozzle of the source would delete ${mark} of its linked replica ${replica}, which run ${run} is connected to; re-route that run or release_copy_links first`,
  error: commandError(
    'EQP_PORT_CONNECTED',
    'delete the connected run of the replica first, or release_copy_links the replica, then delete the nozzle',
    [replica, run],
    ['mark'],
  ),
});

/** A nozzle of a linked source cannot be deleted while a run is connected to the same nozzle of its replica (the sync would leave the run pointing at a nozzle that is gone). */
export const copyLinkGuard: DerivationGuard = {
  domain: 'copy',
  check(previous, next): GuardRefusal | null {
    const slice = getCopy(previous);
    if (slice.linkOrder.length === 0 || previous.building === next.building) return null;
    const piping = getPiping(previous);
    for (const link of ownValues(slice.links, slice.linkOrder)) {
      if (link.kind !== 'equipment') continue;
      const [before, after] = [own(getBuilding(previous).elements, link.replicaId), own(getBuilding(next).elements, link.replicaId)];
      if (before?.category !== 'equipment' || after?.category !== 'equipment') continue;
      const kept = new Set((after.plant?.nozzles ?? []).map((nozzle) => nozzle.mark));
      for (const nozzle of before.plant?.nozzles ?? []) {
        if (kept.has(nozzle.mark)) continue;
        const run = ownValues(piping.runs, piping.runOrder).find((candidate) =>
          [candidate.start.ref, candidate.end.ref].some(
            (ref) => ref?.kind === 'nozzle' && ref.equipmentId === link.replicaId && ref.nozzleId === nozzle.mark,
          ),
        );
        if (run !== undefined) return refusal(link.replicaId, nozzle.mark, run.id);
      }
    }
    return null;
  },
};
