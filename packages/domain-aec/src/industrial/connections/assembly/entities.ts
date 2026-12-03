/**
 * Derived display bodies of the assembly connections (L8): one read-only mesh per connection (`<connection id>/body`), the plates / angles of `connectionBodies`, rebuilt whenever the
 * members or the connections change (`reconcile`), omitted from saved files and re-derived on load.
 */

import type { CadDocument, Entity, MeshSolidEntity } from '@core/model/types';
import { ensureLayerIds } from '../../../shared/derived';
import { boxMesh, connectionBodies } from './bodies';
import { deriveConnection } from './derive';
import { getSteelConnections, steelConnectionsOf } from './model';
import { memberGeos } from './nodes';

export const CONNECTION_LAYER_ID = 'S-CONNECT';
const LAYER_COLORS: ReadonlyMap<string, string> = new Map([[CONNECTION_LAYER_ID, '#7a7a7a']]);
const PREFIX = 'steelcon-';

const isConnectionBody = (id: string): boolean => id.startsWith(PREFIX) && id.endsWith('/body');

/** Ids of the connection bodies present in `doc`. */
export const connectionEntityIds = (doc: Pick<CadDocument, 'entities'>): Set<string> =>
  new Set(Object.keys(doc.entities).filter(isConnectionBody));

/** The body entities the connections of `doc` derive now. */
function bodiesOf(doc: CadDocument): MeshSolidEntity[] {
  const geos = memberGeos(doc);
  return steelConnectionsOf(getSteelConnections(doc)).flatMap((connection): MeshSolidEntity[] => {
    const geo = geos.get(connection.memberId);
    const derived = deriveConnection(geos, connection);
    if (geo === undefined || derived === null) return [];
    const parts = connectionBodies(connection, geo, derived);
    if (parts.length === 0) return [];
    const positions: number[] = [];
    const indices: number[] = [];
    for (const part of parts) {
      const mesh = boxMesh(part.box);
      const offset = positions.length / 3;
      for (const value of mesh.positions) positions.push(value);
      for (const index of mesh.indices) indices.push(index + offset);
    }
    return [
      {
        id: `${connection.id}/body`,
        kind: 'mesh',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        layerId: CONNECTION_LAYER_ID,
        color: '#7a7a7a',
        name: `${connection.kind} ${connection.memberId} ${connection.end}`,
        tags: ['steel-connection', `connection:${connection.id}`, `member:${connection.memberId}`],
        mesh: { positions, indices },
      },
    ];
  });
}

/** `doc` with every connection body rebuilt from the current members and connections. */
export function withConnectionEntities(doc: CadDocument): CadDocument {
  const stale = connectionEntityIds(doc);
  const bodies: Entity[] = bodiesOf(doc);
  const unchanged = bodies.length === stale.size && bodies.every((body) => JSON.stringify(doc.entities[body.id]) === JSON.stringify(body));
  if (unchanged) return doc;
  const entities: Record<string, Entity> = {};
  for (const [id, entity] of Object.entries(doc.entities)) if (!stale.has(id)) entities[id] = entity;
  const fresh = new Set(bodies.map((body) => body.id));
  const order = doc.order.filter((id) => !stale.has(id) || fresh.has(id));
  for (const body of bodies) {
    entities[body.id] = body;
    if (!stale.has(body.id)) order.push(body.id);
  }
  const { layers, layerOrder } = ensureLayerIds(doc.layers, doc.layerOrder, new Set(bodies.map((body) => body.layerId)), LAYER_COLORS);
  return {
    ...doc,
    entities,
    order,
    layers,
    layerOrder,
    selection: doc.selection.filter((id) => entities[id] !== undefined || !stale.has(id)),
  };
}

/** `doc` without any connection body (the slice is gone): scans the entities, so call it only when the slice was just removed. */
export function withoutConnectionEntities(doc: CadDocument): CadDocument {
  const stale = new Set(Object.keys(doc.entities).filter(isConnectionBody));
  if (stale.size === 0) return doc;
  return {
    ...doc,
    entities: Object.fromEntries(Object.entries(doc.entities).filter(([id]) => !stale.has(id))),
    order: doc.order.filter((id) => !stale.has(id)),
    selection: doc.selection.filter((id) => !stale.has(id)),
  };
}
