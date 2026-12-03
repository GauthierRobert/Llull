/** `delete_conveyor` and `delete_transfer_chute` (gap 12 S3P-CIV-03): remove a record of the slice; its derived bodies go with it. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { materialHandlingEntityIds, withMaterialHandlingEntities } from './bodies';
import { refuse } from './codes';
import { findChute, findConveyor } from './lookup';
import { chutesOf, getMaterialHandling, withMaterialHandling, type MaterialHandlingSlice } from './model';

const without = <T>(record: Readonly<Record<string, T>>, ids: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([id]) => !ids.has(id)));

/** `slice` without the conveyors and chutes in the sets. */
function removed(slice: MaterialHandlingSlice, conveyors: ReadonlySet<string>, chutes: ReadonlySet<string>): MaterialHandlingSlice {
  return {
    ...slice,
    conveyors: without(slice.conveyors, conveyors),
    conveyorOrder: slice.conveyorOrder.filter((id) => !conveyors.has(id)),
    chutes: without(slice.chutes, chutes),
    chuteOrder: slice.chuteOrder.filter((id) => !chutes.has(id)),
  };
}

function result(doc: CadDocument, next0: CadDocument, summary: string, ids: string[], data: Record<string, unknown>): CommandResult {
  const next = withMaterialHandlingEntities(next0);
  const gone = [...materialHandlingEntityIds(doc)].filter((id) => next.entities[id] === undefined).sort();
  return { document: next, summary, affected: [...ids, ...gone], data: { ...data, removedBodyIds: gone } };
}

/**
 * @affects systems.materialHandling.conveyors[id] (and, with cascade, the chutes that touch it) + their derived bodies
 * @invariant a conveyor that discharges into, or receives from, a chute is not deleted without cascade; nothing else changes
 * @failure unknown conveyor -> CNV_UNKNOWN; chutes still attached -> CNV_HAS_CHUTES (named in the refusal); non-mm -> CNV_UNITS_UNSUPPORTED
 */
export const deleteConveyor = defineCommand({
  name: 'delete_conveyor',
  description:
    'Delete a belt conveyor (id or mark) and its derived bodies. A conveyor that a transfer chute discharges from or lands on is refused with CNV_HAS_CHUTES naming the chutes; cascade true deletes those chutes with it. ' +
    'Returns removed { conveyor, chutes[] } and removedBodyIds.',
  params: z.object({
    conveyor: z.string().min(1).describe('Conveyor id or mark.'),
    cascade: z.boolean().optional().describe('Also delete the transfer chutes that touch this conveyor (default false: refuse).'),
  }),
  run: (doc, { conveyor, cascade }): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'delete_conveyor', 'CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    const slice = getMaterialHandling(doc);
    const record = findConveyor(slice, conveyor);
    if (record === undefined) return refuse(doc, 'delete_conveyor', 'CNV_UNKNOWN', `no conveyor ${conveyor}`, [], ['conveyor']);
    const attached = chutesOf(slice).filter(
      (chute) => chute.fromConveyor === record.id || ('conveyor' in chute.to && chute.to.conveyor === record.id),
    );
    if (attached.length > 0 && cascade !== true)
      return refuse(
        doc,
        'delete_conveyor',
        'CNV_HAS_CHUTES',
        `${record.mark} has transfer chute(s) ${attached.map((chute) => chute.mark).join(', ')}`,
        [record.id, ...attached.map((chute) => chute.id)],
        ['conveyor'],
      );
    const next0 = withMaterialHandling(doc, removed(slice, new Set([record.id]), new Set(attached.map((chute) => chute.id))));
    return result(
      doc,
      next0,
      `Deleted belt conveyor ${record.mark} (${record.id})${attached.length === 0 ? '' : ` and chute(s) ${attached.map((chute) => chute.mark).join(', ')}`}.`,
      [record.id, ...attached.map((chute) => chute.id)],
      { removed: { conveyor: record.id, chutes: attached.map((chute) => chute.id) } },
    );
  },
});

/**
 * @affects systems.materialHandling.chutes[id] + its derived body `<id>/hood`
 * @failure unknown chute -> CHT_UNKNOWN; non-mm -> CNV_UNITS_UNSUPPORTED
 */
export const deleteTransferChute = defineCommand({
  name: 'delete_transfer_chute',
  description:
    'Delete a transfer chute (id or mark) and its derived body; the conveyors it joins are untouched. Returns removed { chute } and removedBodyIds.',
  params: z.object({ chute: z.string().min(1).describe('Chute id or mark.') }),
  run: (doc, { chute }): CommandResult => {
    if (doc.units !== 'mm') return refuse(doc, 'delete_transfer_chute', 'CNV_UNITS_UNSUPPORTED', `the document is in ${doc.units}`);
    const slice = getMaterialHandling(doc);
    const record = findChute(slice, chute);
    if (record === undefined) return refuse(doc, 'delete_transfer_chute', 'CHT_UNKNOWN', `no transfer chute ${chute}`, [], ['chute']);
    return result(
      doc,
      withMaterialHandling(doc, removed(slice, new Set(), new Set([record.id]))),
      `Deleted transfer chute ${record.mark} (${record.id}).`,
      [record.id],
      { removed: { chute: record.id } },
    );
  },
});
