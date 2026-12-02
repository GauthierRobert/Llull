/**
 * Derived sleeve bodies (FR-S3P-18, S3P-PIP-22): one read-only hollow tube (`<provision id>/sleeve`) per approved / built sleeve provision, along its frozen or followed snapshot (point, axis,
 * void length), outer size = inner size + 3 mm wall. Rebuilt whenever provisions, services or hosts change (`reconcile`), omitted from saved files and re-derived on load.
 */

import type { CadDocument, Entity, MeshSolidEntity, Vec2 } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, scale3 } from '@lib/vec3';
import { circlePolygon } from '@lib/arc';
import { ensureLayerIds } from '../../shared/derived';
import { sweepFrame, sweepMesh } from '../../shared/mesh';
import { getPenetrations, provisionsOf, type Provision } from './model';

export const SLEEVE_LAYER_ID = 'S-SLEEVE';
const LAYER_COLORS: ReadonlyMap<string, string> = new Map([[SLEEVE_LAYER_ID, '#c0392b']]);
/** Sleeve wall, mm. */
const SLEEVE_WALL_MM = 3;

const isSleeveBody = (id: string): boolean => id.startsWith('provision-') && id.endsWith('/sleeve');

/** Ids of the sleeve bodies present in `doc`. */
export const sleeveEntityIds = (doc: Pick<CadDocument, 'entities' | 'systems'>): Set<string> =>
  doc.systems?.penetrations === undefined ? new Set() : new Set(Object.keys(doc.entities).filter(isSleeveBody));

const rect = (width: number, height: number): Vec2[] => [
  [-width / 2, -height / 2],
  [width / 2, -height / 2],
  [width / 2, height / 2],
  [-width / 2, height / 2],
];

function bodyOf(provision: Provision): MeshSolidEntity | null {
  const half = scale3(provision.axis, provision.sleeveLengthMm / 2);
  const start: Vec3 = add3(provision.point, scale3(half, -1));
  const end: Vec3 = add3(provision.point, half);
  const frame = sweepFrame(start, end, 0);
  if (frame === null) return null;
  const roll = Math.atan2(-dot3(provision.uAxis, frame.v), dot3(provision.uAxis, frame.u));
  const [width, height] = provision.sizeMm;
  const [outer, hole]: [Vec2[], Vec2[]] =
    provision.shape === 'round'
      ? [circlePolygon([0, 0], width / 2 + SLEEVE_WALL_MM, 24), circlePolygon([0, 0], width / 2, 24)]
      : [rect(width + 2 * SLEEVE_WALL_MM, height + 2 * SLEEVE_WALL_MM), rect(width, height)];
  const mesh = sweepMesh(outer, [hole], start, end, roll, 1);
  if (mesh === null) return null;
  return {
    id: `${provision.id}/sleeve`,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: SLEEVE_LAYER_ID,
    color: '#c0392b',
    name: `sleeve ${provision.sourceId} x ${provision.hostId}`,
    tags: ['penetration-sleeve', `provision:${provision.id}`],
    mesh,
  };
}

/** `doc` without any sleeve body (the penetrations slice is gone): scans the entities, so call it only when the slice was just removed. */
export function withoutSleeveEntities(doc: CadDocument): CadDocument {
  const stale = new Set(Object.keys(doc.entities).filter(isSleeveBody));
  if (stale.size === 0) return doc;
  return {
    ...doc,
    entities: Object.fromEntries(Object.entries(doc.entities).filter(([id]) => !stale.has(id))),
    order: doc.order.filter((id) => !stale.has(id)),
    selection: doc.selection.filter((id) => !stale.has(id)),
  };
}

/** `doc` with the sleeve bodies of the approved / built sleeve provisions rebuilt. */
export function withSleeveEntities(doc: CadDocument): CadDocument {
  const stale = sleeveEntityIds(doc);
  const bodies: Entity[] = provisionsOf(getPenetrations(doc)).flatMap((provision) => {
    const body =
      provision.type === 'sleeve' && (provision.status === 'approved' || provision.status === 'built') ? bodyOf(provision) : null;
    return body === null ? [] : [body];
  });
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
