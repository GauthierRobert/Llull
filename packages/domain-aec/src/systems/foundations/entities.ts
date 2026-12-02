/**
 * Derived display bodies of equipment foundations (L8): one read-only mesh per foundation (`efnd-<equipment id>/body`) plus the grout pad
 * (`efnd-<equipment id>/grout`) when the grout is thicker than 0. Rebuilt whenever the foundations, the equipment or its ports change (`reconcile`) and omitted
 * from saved files.
 */

import { own } from '../shared/own';
import type { CadDocument, Entity, MeshSolidEntity, Vec2 } from '@core/model/types';
import { fromMm } from '@core/model/units';
import { ensureLayerIds } from '../../shared/derived';
import { prismMesh } from '../../shared/mesh';
import { concreteLevels, sizedFoundations, worldOutline, type SizedFoundation } from './size';

export const FOUNDATION_LAYER_ID = 'layer-equipment-foundations';
const LAYER_COLORS: ReadonlyMap<string, string> = new Map([[FOUNDATION_LAYER_ID, '#a8a39a']]);

const isFoundationBody = (id: string): boolean => id.startsWith('efnd-') && (id.endsWith('/body') || id.endsWith('/grout'));

/** Ids of the foundation bodies present in `doc`. */
export const foundationEntityIds = (doc: Pick<CadDocument, 'entities'>): Set<string> =>
  new Set(Object.keys(doc.entities).filter(isFoundationBody));

function mesh(
  id: string,
  name: string,
  color: string,
  outline: Vec2[],
  bottom: number,
  top: number,
  tags: string[],
): MeshSolidEntity | null {
  const geometry = prismMesh(outline, [], ([x, y], side) => [x, y, side === 1 ? top : bottom]);
  return geometry === null
    ? null
    : { id, kind: 'mesh', position: [0, 0, 0], rotation: [0, 0, 0], layerId: FOUNDATION_LAYER_ID, color, name, tags, mesh: geometry };
}

function bodiesOf(doc: CadDocument, sized: SizedFoundation): Entity[] {
  const { top, bottom } = concreteLevels(sized, doc);
  const tags = ['equipment-foundation', `foundation-of:${sized.element.id}`];
  const out: Entity[] = [];
  const body = mesh(
    `efnd-${sized.element.id}/body`,
    `${sized.record.type} foundation ${sized.element.mark}`,
    '#a8a39a',
    worldOutline(sized, doc),
    bottom,
    top,
    tags,
  );
  if (body !== null) out.push(body);
  if (sized.record.groutMm > 0) {
    const [halfX, halfY] = [sized.footprintMm[0] / 2, sized.footprintMm[1] / 2];
    const footprint: Vec2[] = [
      [-halfX, -halfY],
      [halfX, -halfY],
      [halfX, halfY],
      [-halfX, halfY],
    ];
    const grout = mesh(
      `efnd-${sized.element.id}/grout`,
      `grout ${sized.element.mark}`,
      '#d9d6cf',
      worldOutline(sized, doc, footprint),
      top,
      top + fromMm(doc, sized.record.groutMm),
      tags,
    );
    if (grout !== null) out.push(grout);
  }
  return out;
}

/** `doc` with every foundation body rebuilt from the current foundations and equipment (a foundation whose equipment is gone has none). */
export function withFoundationEntities(doc: CadDocument): CadDocument {
  const stale = new Set(Object.keys(doc.entities).filter(isFoundationBody));
  const bodies = sizedFoundations(doc).flatMap((sized) => bodiesOf(doc, sized));
  const unchanged =
    bodies.length === stale.size && bodies.every((body) => JSON.stringify(own(doc.entities, body.id)) === JSON.stringify(body));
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
