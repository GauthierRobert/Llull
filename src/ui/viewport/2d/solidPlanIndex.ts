// Broad phase of the 2D view's interaction with solids: the plan footprint of every 3D solid in a static BVH, so snapping, picking and
// box selection project only the solids near the cursor or the box (each projection is ~2 ms; a plant has 11 000 solids). The footprint
// is the solid's world AABB grown by PAD_FRACTION of its largest size: centre lines overshoot an outline by a quarter of a radius at
// most, so every drawn point of a solid lies inside its footprint and a query returns a superset of the solids that can match.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import { type InstanceBvh, buildInstanceBvh } from '@core/geometry/instanceBvh';
import { type CadDocument, type Entity, is3D } from '@core/model/types';

const PAD_FRACTION = 0.3;

/** A plan rectangle, closed (touching counts). */
export interface PlanBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface PlanIndex {
  readonly order: ReadonlyArray<string>;
  readonly components: CadDocument['components'];
  readonly solids: Entity[];
  readonly boxes: Float64Array;
  readonly bvh: InstanceBvh;
}

const indexes = new WeakMap<object, PlanIndex>();
/** Per entity object (immutable) and components record: an instance's footprint depends on its component. */
const footprints = new WeakMap<Entity, { readonly components: unknown; readonly box: PlanBox }>();

function footprint(document: Pick<CadDocument, 'entities' | 'components'>, entity: Entity): PlanBox {
  const cached = footprints.get(entity);
  const components = entity.kind === 'instance' ? document.components : undefined;
  if (cached !== undefined && cached.components === components) return cached.box;
  const { min, max } = entityBoundsInDoc(document as CadDocument, entity);
  const pad = PAD_FRACTION * Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) + 1e-9;
  const box = { minX: min[0] - pad, minY: min[1] - pad, maxX: max[0] + pad, maxY: max[1] + pad };
  footprints.set(entity, { components, box });
  return box;
}

function planIndex(document: Pick<CadDocument, 'entities' | 'order' | 'components'>): PlanIndex {
  const cached = indexes.get(document.entities);
  if (cached !== undefined && cached.order === document.order && cached.components === document.components) return cached;
  const solids = document.order.flatMap((id) => {
    const entity = document.entities[id];
    return entity !== undefined && is3D(entity) ? [entity] : [];
  });
  const boxes = new Float64Array(solids.length * 6);
  solids.forEach((solid, index) => {
    const box = footprint(document, solid);
    boxes.set([box.minX, box.minY, -1, box.maxX, box.maxY, 1], index * 6);
  });
  const index = { order: document.order, components: document.components, solids, boxes, bvh: buildInstanceBvh(boxes) };
  indexes.set(document.entities, index);
  return index;
}

/** The 3D solids whose footprint overlaps `box`, in document order, each with whether its footprint lies wholly inside `box`. */
export function solidsInBox(
  document: Pick<CadDocument, 'entities' | 'order' | 'components'>,
  box: PlanBox,
): Array<{ readonly solid: Entity; readonly inside: boolean }> {
  const index = planIndex(document);
  return index.bvh.boxQuery([box.minX, box.minY, 0], [box.maxX, box.maxY, 0]).map((i) => {
    const o = i * 6;
    const inside =
      (index.boxes[o] as number) >= box.minX &&
      (index.boxes[o + 1] as number) >= box.minY &&
      (index.boxes[o + 3] as number) <= box.maxX &&
      (index.boxes[o + 4] as number) <= box.maxY;
    return { solid: index.solids[i] as Entity, inside };
  });
}

/** The 3D solids whose footprint comes within `radius` of `point`, in document order. */
export function solidsNear(
  document: Pick<CadDocument, 'entities' | 'order' | 'components'>,
  point: readonly [number, number],
  radius: number,
): Entity[] {
  const box = { minX: point[0] - radius, minY: point[1] - radius, maxX: point[0] + radius, maxY: point[1] + radius };
  return solidsInBox(document, box).map(({ solid }) => solid);
}
