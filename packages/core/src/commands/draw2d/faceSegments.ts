/** Straight pieces of every 2D linework entity on one work plane, in that plane's coordinates, for pick-point hatching over loose lines. */

import type { CadDocument, Entity, Vec2 } from '../../model/types';
import type { PlanarSegment } from '../../geometry/planarGraph';
import { entityCurves } from '../../geometry/entityCurves';
import { sampleChain } from '../../geometry/curveSegments';
import { MAX_FACE_SEGMENTS } from '../../geometry/planarFaces';
import { type WorkPlane, isRefusal, offsetInFrame } from './regionLoops';

export interface PlaneLinework {
  /** Segments; `owner` indexes `ids`. */
  readonly segments: PlanarSegment[];
  /** Entity ids that contributed linework, in document order. */
  readonly ids: string[];
  /** Entities of a linework kind lying on other planes (ignored). */
  readonly otherPlane: number;
  /** True when the cap was hit: the linework is incomplete. */
  readonly truncated: boolean;
}

/** Kinds whose outline is linework: everything `entityCurves` reads except points. */
const LINEWORK_KINDS: ReadonlySet<string> = new Set(['line', 'arc', 'circle', 'ellipse', 'rectangle', 'polyline', 'spline']);

function pieces(entity: Entity, offset: Vec2): Array<[Vec2, Vec2]> {
  const curves = entityCurves(entity);
  if (curves === null) return [];
  const ring = sampleChain(curves.curves, curves.closed).map(([x, y]): Vec2 => [x + offset[0], y + offset[1]]);
  const path = curves.closed && ring.length > 0 ? [...ring, ring[0] as Vec2] : ring;
  return path.slice(1).map((end, index): [Vec2, Vec2] => [path[index] as Vec2, end]);
}

/**
 * The linework of `doc` on `frame`: lines, arcs, circles, ellipses, rectangles, polylines and splines tessellated into straight segments.
 * Stops collecting once more than MAX_FACE_SEGMENTS segments exist (`truncated`).
 */
export function planeLinework(doc: CadDocument, frame: WorkPlane): PlaneLinework {
  const segments: PlanarSegment[] = [];
  const ids: string[] = [];
  let otherPlane = 0;
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity === undefined || !LINEWORK_KINDS.has(entity.kind)) continue;
    const offset = offsetInFrame(entity, frame);
    if (isRefusal(offset)) {
      otherPlane += 1;
      continue;
    }
    const owner = ids.length;
    const found = pieces(entity, offset).filter(([a, b]) => a[0] !== b[0] || a[1] !== b[1]);
    if (found.length === 0) continue;
    ids.push(id);
    for (const [a, b] of found) segments.push({ a, b, owner });
    if (segments.length > MAX_FACE_SEGMENTS) return { segments, ids, otherPlane, truncated: true };
  }
  return { segments, ids, otherPlane, truncated: false };
}
