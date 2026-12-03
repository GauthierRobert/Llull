import type { ExplodeOffset } from '../model/joints';
import { isSheet } from '../model/curveKinds';
import { is3D, type CadDocument, type Entity } from '../model/types';
import type { Vec3 } from '../model/vectors';
import { dot3, len3, scale3, sub3 } from '../lib/vec3';
import { boundsCenter, boundsDiagonalRadius, entityBoundsInDoc, mergeBounds, type Bounds } from './bounds';

/** Most bodies one automatic exploded view may hold: every exploded body leaves the batched renderer (09 EXP FR-EXP-07). */
export const MAX_EXPLODE_BODIES = 5_000;

export type ExplodeLayoutFailure = 'EXP_NOT_A_BODY' | 'EXP_TOO_FEW_BODIES' | 'EXP_TOO_MANY_BODIES' | 'EXP_NOTHING_MOVES';

type ExplodeLayout =
  | {
      readonly ok: true;
      readonly offsets: ExplodeOffset[];
      /** Centre of the union bounding box of the exploded bodies. */
      readonly center: Vec3;
      /** Bodies considered (moved or not). */
      readonly bodies: number;
      /** Longest offset. */
      readonly maxDistance: number;
    }
  | { readonly ok: false; readonly code: ExplodeLayoutFailure; readonly ids: readonly string[] };

/** A body an exploded view can move: a solid, mesh, instance or sheet (never an image underlay, a 2D shape, a curve or a scene object). */
function isExplodableBody(entity: Entity): boolean {
  return (is3D(entity) && entity.kind !== 'image') || isSheet(entity);
}

function bodiesOf(doc: CadDocument, ids: readonly string[] | undefined): Entity[] | { readonly notBodies: string[] } {
  if (ids === undefined) {
    const hiddenLinks = new Set(
      Object.values(doc.links ?? {})
        .filter((link) => !link.overrides.visible)
        .map((link) => link.instanceId),
    );
    return doc.order.flatMap((id) => {
      const entity = doc.entities[id];
      const drawn = entity !== undefined && doc.layers[entity.layerId]?.visible !== false && !hiddenLinks.has(id);
      return drawn && isExplodableBody(entity) ? [entity] : [];
    });
  }
  const unique = [...new Set(ids)];
  const notBodies = unique.filter((id) => {
    const entity = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
    return entity === undefined || !isExplodableBody(entity);
  });
  if (notBodies.length > 0) return { notBodies };
  return unique.flatMap((id) => doc.entities[id] ?? []);
}

/**
 * Automatic exploded layout (09 EXP): every body moves by `factor × P(c − C)`, `c` the centre of its world bounding box, `C` the centre of
 * the union box of the exploded bodies, `P` the identity (radial) or the projection on `unitAxis`. A body that would move by no more than
 * 1e-9 of the model size gets no offset.
 * @pure
 * @invariant offsets follow document order (or the order of `ids`), one per body at most, all in step 1
 */
export function explodeLayout(
  doc: CadDocument,
  options: { readonly factor: number; readonly unitAxis?: Vec3 | undefined; readonly ids?: readonly string[] | undefined },
): ExplodeLayout {
  const bodies = bodiesOf(doc, options.ids);
  if (!Array.isArray(bodies)) return { ok: false, code: 'EXP_NOT_A_BODY', ids: bodies.notBodies };
  if (bodies.length > MAX_EXPLODE_BODIES) return { ok: false, code: 'EXP_TOO_MANY_BODIES', ids: [] };
  const boxes = bodies.map((body): Bounds => entityBoundsInDoc(doc, body));
  const [first, ...rest] = boxes;
  if (first === undefined || rest.length === 0) return { ok: false, code: 'EXP_TOO_FEW_BODIES', ids: bodies.map((body) => body.id) };
  const union = rest.reduce(mergeBounds, first);
  const center = boundsCenter(union);
  const epsilon = 1e-9 * Math.max(1, 2 * boundsDiagonalRadius(union));
  const axis = options.unitAxis;
  const offsets: ExplodeOffset[] = [];
  let maxDistance = 0;
  bodies.forEach((body, index) => {
    const box = boxes[index];
    if (box === undefined) return;
    const radial = sub3(boundsCenter(box), center);
    const raw = scale3(axis === undefined ? radial : scale3(axis, dot3(radial, axis)), options.factor);
    // + 0 turns -0 into 0: a stored vector must survive a JSON round trip unchanged.
    const vector: Vec3 = [raw[0] + 0, raw[1] + 0, raw[2] + 0];
    const distance = len3(vector);
    if (distance <= epsilon) return;
    maxDistance = Math.max(maxDistance, distance);
    offsets.push({ target: body.id, vector, step: 1 });
  });
  if (offsets.length === 0) return { ok: false, code: 'EXP_NOTHING_MOVES', ids: bodies.map((body) => body.id) };
  return { ok: true, offsets, center, bodies: bodies.length, maxDistance };
}
