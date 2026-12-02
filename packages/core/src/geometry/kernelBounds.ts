import type { CadDocument, Entity, InstanceEntity } from '../model/types';
import type { GeometryKernel } from './kernel';
import { type Bounds, entityBoundsInDoc, mergeBounds } from './bounds';
import { recipeOf } from './shapeRecipe';
import { expandInstance } from './instanceExpansion';

/** Where a bounds answer came from: the kernel's tight box of the placed shape, or the analytic / corner estimate (a superset of the geometry). */
export type BoundsSource = 'exact' | 'conservative';

/** Kinds the kernel builds from the entity alone and whose analytic bounds are loose once placed (box, cylinder and sphere are closed-form). */
const KERNEL_BOUNDS_KINDS: ReadonlySet<Entity['kind']> = new Set([
  'extrusion',
  'revolution',
  'sweep',
  'loft',
  'wedge',
  'pyramid',
  'cone',
  'torus',
]);

/** True when the kernel can build `e` from the entity alone and its analytic box is loose once placed. */
const isKernelBacked = (e: Entity): boolean => (e.kind === 'mesh' ? e.brep !== undefined : KERNEL_BOUNDS_KINDS.has(e.kind));

/** Kinds whose closed-form world box is provably tight at any rotation: sphere, cylinder (half-axis·|n| + r·sqrt(1-n²) per axis) and box (its 8 corners). */
export const CLOSED_FORM_TIGHT: ReadonlySet<Entity['kind']> = new Set(['box', 'cylinder', 'sphere']);

/**
 * Tight world AABB of a kernel-backed solid: `BRepBndLib::AddOptimal` of its exact shape as placed (position and rotation applied), through
 * `kernel.shapeBounds`. Null when there is no such kernel, the entity has no exact shape (box, mesh without B-rep, 2D, instance), or the
 * kernel refuses; callers then keep `orientedEntityBounds` and report `'conservative'`.
 * @invariant kernel-optional: never throws for a kernel failure
 */
export function kernelEntityBounds(e: Entity, kernel: GeometryKernel | null | undefined): Bounds | null {
  if (kernel?.shapeBounds === undefined || !isKernelBacked(e)) return null;
  try {
    const shape = kernel.evaluate(recipeOf(e));
    const box = shape === null ? null : kernel.shapeBounds(shape);
    return box === null ? null : { min: box.min, max: box.max };
  } catch {
    return null;
  }
}

/** A world box and where it came from: `'exact'` (the kernel's tight box or a closed form that is tight at any rotation) or `'conservative'` (an analytic / mesh estimate, a superset). */
interface BoundsReading {
  readonly bounds: Bounds;
  readonly source: BoundsSource;
}

/** Reads the world box of entities of one document for a correctness-relevant consumer; remembers which kernel-backed ones fell back to the mesh box. */
export interface BoundsReader {
  read(e: Entity): BoundsReading;
  /** Ids (`<instance>/<child>` inside instances) of kernel-backed entities measured on the mesh / analytic box although a kernel with `shapeBounds` was present. */
  fallbackIds(): readonly string[];
}

const MAX_NESTING = 8;

/**
 * Bounds reader of one command run: the kernel's tight box of a kernel-backed entity, the merged exact boxes of an instance's expanded children
 * (the walk of `find_contacts`), else `entityBoundsInDoc`. Circuit breaker: after the first refusal / failure of the kernel on a kernel-backed entity
 * the rest of the run is measured on mesh boxes (each such entity is listed in `fallbackIds`), so a sick kernel costs one timeout, not one per part.
 * @invariant kernel-optional: no kernel (or none with `shapeBounds`) -> every box is the entityBoundsInDoc box and `fallbackIds` is empty
 */
export function createBoundsReader(doc: CadDocument, kernel: GeometryKernel | null | undefined): BoundsReader {
  const usable = kernel?.shapeBounds !== undefined;
  const fallback: string[] = [];
  let tripped = false;
  const meshReading = (e: Entity): BoundsReading => ({
    bounds: entityBoundsInDoc(doc, e),
    source: CLOSED_FORM_TIGHT.has(e.kind) ? 'exact' : 'conservative',
  });
  const readLeaf = (e: Entity, path: string): BoundsReading => {
    if (!isKernelBacked(e)) return meshReading(e);
    if (!tripped) {
      const box = kernelEntityBounds(e, kernel);
      if (box !== null) return { bounds: box, source: 'exact' };
      tripped = true;
    }
    fallback.push(`${path}${e.id}`);
    return meshReading(e);
  };
  const readAt = (e: Entity, path: string, depth: number): BoundsReading => {
    if (!usable) return meshReading(e);
    if (e.kind !== 'instance') return readLeaf(e, path);
    const component = Object.hasOwn(doc.components, e.componentId) ? doc.components[e.componentId] : undefined;
    if (component === undefined || component.order.length === 0 || depth >= MAX_NESTING) return meshReading(e);
    const prefix = `expanded::${e.id}::`;
    const [sx, sy, sz] = (e as InstanceEntity).scale ?? [1, 1, 1];
    const uniform = Math.abs(sx) === Math.abs(sy) && Math.abs(sy) === Math.abs(sz);
    const children = expandInstance(e as InstanceEntity, component).map((child): BoundsReading => {
      const reading = readAt(
        { ...child, id: child.id.startsWith(prefix) ? child.id.slice(prefix.length) : child.id },
        `${path}${e.id}/`,
        depth + 1,
      );
      // a nested instance under a non-uniform scale is expanded with the geometric-mean scale (approximation): never claim 'exact'
      return child.kind === 'instance' && !uniform ? { ...reading, source: 'conservative' } : reading;
    });
    const [first, ...rest] = children;
    if (first === undefined) return meshReading(e);
    return {
      bounds: rest.reduce((merged, reading) => mergeBounds(merged, reading.bounds), first.bounds),
      source: children.every((reading) => reading.source === 'exact') ? 'exact' : 'conservative',
    };
  };
  return { read: (e) => readAt(e, '', 0), fallbackIds: () => fallback };
}
