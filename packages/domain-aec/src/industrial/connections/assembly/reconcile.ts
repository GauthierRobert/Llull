/** Re-derivation of the steel connections after a command (TR-S3P-07): records of deleted members are dropped, frame connections follow their moved support, the bodies are rebuilt. */

import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { getBuilding } from '../../../building/model';
import { connectionEntityIds, withConnectionEntities, withoutConnectionEntities } from './entities';
import { followFrameConnections } from './follow';
import { getSteelConnections, withSteelConnections } from './model';

const QUIET = { notes: [], affected: [] } as const;

/** @invariant returns `next` itself, no notes, when nothing a connection depends on changed (reference checks); a second reconcile is a no-op */
export function reconcileSteelConnections(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.plant?.steelConnections;
  if (slice === undefined && previous.plant?.steelConnections !== undefined) return { document: withoutConnectionEntities(next), ...QUIET };
  if (slice === undefined && (previous.plant?.steelConnections === undefined || connectionEntityIds(next).size === 0))
    return { document: next, ...QUIET };
  if (previous.plant?.steelConnections === slice && getBuilding(previous).elements === getBuilding(next).elements)
    return { document: next, ...QUIET };
  let document = next;
  const notes: string[] = [];
  const affected: string[] = [];
  if (slice !== undefined && slice.order.length > 0) {
    const elements = getBuilding(next).elements;
    const gone = new Set(
      slice.order.filter((id) => {
        const record = slice.connections[id];
        return record === undefined || !Object.hasOwn(elements, record.memberId) || !Object.hasOwn(elements, record.supportId);
      }),
    );
    if (gone.size > 0) {
      document = withSteelConnections(document, {
        ...getSteelConnections(document),
        connections: Object.fromEntries(Object.entries(slice.connections).filter(([id]) => !gone.has(id))),
        order: slice.order.filter((id) => !gone.has(id)),
      });
      notes.push(`Dropped ${gone.size} steel connection record(s) of deleted members (${[...gone].join(', ')}).`);
      appendAll(affected, [...gone]);
    }
    const followed = followFrameConnections(previous, document);
    if (followed.moved.length > 0) {
      document = followed.document;
      notes.push(`Frame connection(s) re-evaluated: moved the end of ${followed.moved.join(', ')} with its support.`);
      appendAll(affected, followed.moved);
    }
  }
  const rebuilt = withConnectionEntities(document);
  if (rebuilt !== document) {
    const changed = [...new Set([...connectionEntityIds(document), ...connectionEntityIds(rebuilt)])].filter(
      (id) => JSON.stringify(document.entities[id]) !== JSON.stringify(rebuilt.entities[id]),
    );
    document = rebuilt;
    if (changed.length > 0) notes.push(`steel connections: re-derived ${changed.length} connection body(ies).`);
    appendAll(affected, changed);
  }
  return document === next ? { document: next, ...QUIET } : { document, notes, affected };
}
