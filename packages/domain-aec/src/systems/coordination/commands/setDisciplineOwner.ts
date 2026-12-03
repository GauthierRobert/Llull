import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCoordination } from '../codes';
import { DISCIPLINES, getCoordination, ownerOf, ownershipOf, withCoordination, type Discipline } from '../model';
import { resolveObject } from '../resolve';

const NAME = 'set_discipline_owner';

/**
 * @affects doc.systems.coordination.ownership.owners (object id -> discipline)
 * @invariant all-or-nothing: every object is resolved, and judged against the active discipline, before any owner changes; ids are canonical object ids (a plant tag resolves to its model object), so a rename never orphans an owner; discipline "none" releases
 * @failure unknown / ambiguous object -> S3P_OBJECT_UNKNOWN / S3P_OBJECT_AMBIGUOUS; an object owned by another discipline than the active one while no override is set -> S3P_DISCIPLINE_OWNED
 */
export const setDisciplineOwner = defineCommand({
  name: NAME,
  description:
    'Record which discipline owns model objects: piping, hvac, electrical, structure or equipment ("none" releases them). Ownership is document data; it only acts while an active discipline is set ' +
    '(set_active_discipline): then every command whose result changes or removes an object owned by ANOTHER discipline (its entity, building element, plant record, routed line / run, tie-in, containment run, duct run with its inline components and terminals, also by re-derivation) is refused with S3P_DISCIPLINE_OWNED, ' +
    'unless the active discipline was set with a forceReason. Handing over an object owned by another discipline is itself such an edit. ' +
    'objectIds accepts entity ids, building element ids, plant tags and plant object ids, routed line / tie-in / inline component ids, containment run ids (crun-*) and duct run ids (duct-*); all are checked before any is set. ' +
    'Returns data = { owners [{ objectId, from, to }] } (from / to null = nobody); affected = the canonical object ids. Next: set_active_discipline; todo_list shows INT_DANGLING_HOST for the owner of a deleted object.',
  params: z.object({
    objectIds: z
      .array(z.string().max(512))
      .min(1)
      .max(1000)
      .describe(
        'Objects to assign: entity ids, building element ids, plant tags or plant object ids, routed line / tie-in / inline component ids, containment run ids (route_containment, convert_cable_tray) or duct run ids (route_duct).',
      ),
    discipline: z
      .enum([...DISCIPLINES, 'none'])
      .describe('Owning discipline: piping, hvac, electrical, structure, equipment; "none" releases the objects (nobody owns them).'),
  }),
  run: (doc, params): CommandResult => {
    const ids: string[] = [];
    for (const reference of params.objectIds) {
      const resolved = resolveObject(doc, reference);
      if (!resolved.ok) return refuseCoordination(doc, NAME, resolved.code, resolved.message, [reference], ['objectIds']);
      if (!ids.includes(resolved.id)) ids.push(resolved.id);
    }
    const slice = getCoordination(doc);
    const record = ownershipOf(slice);
    if (record.active !== undefined && record.forceReason === undefined) {
      const foreign = ids.filter((id) => {
        const owner = ownerOf(record, id);
        return owner !== undefined && owner !== record.active;
      });
      if (foreign.length > 0)
        return refuseCoordination(
          doc,
          NAME,
          'S3P_DISCIPLINE_OWNED',
          `${foreign.map((id) => `${id} (${ownerOf(record, id)})`).join(', ')} belong${foreign.length === 1 ? 's' : ''} to another discipline than the active ${record.active}`,
          foreign,
          ['objectIds'],
        );
    }
    const to: Discipline | null = params.discipline === 'none' ? null : params.discipline;
    const changes = ids
      .map((objectId) => ({ objectId, from: ownerOf(record, objectId) ?? null, to }))
      .filter((change) => change.from !== to);
    if (changes.length === 0)
      return {
        document: doc,
        summary: `${NAME}: ${ids.join(', ')} already ${to === null ? 'owned by nobody' : `owned by ${to}`}; nothing changed.`,
        affected: [],
        data: { owners: [] },
      };
    const owners: Record<string, Discipline> = { ...record.owners };
    for (const { objectId } of changes) {
      if (to === null) delete owners[objectId];
      else owners[objectId] = to;
    }
    const changed = changes.map((change) => change.objectId);
    return {
      document: withCoordination(doc, { ...slice, ownership: { ...record, owners } }),
      summary: `${NAME}: ${changed.length} object(s) ${to === null ? 'released' : `owned by ${to}`} (${changed.join(', ')}).`,
      affected: changed,
      data: { owners: changes },
    };
  },
});
