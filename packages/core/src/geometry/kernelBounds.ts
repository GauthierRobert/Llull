import type { CadDocument, Entity } from '../model/types';
import type { GeometryKernel } from './kernel';
import { type Bounds, entityBoundsInDoc } from './bounds';
import { recipeOf } from './shapeRecipe';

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

/**
 * Tight world AABB of a kernel-backed solid: `BRepBndLib::AddOptimal` of its exact shape as placed (position and rotation applied), through
 * `kernel.shapeBounds`. Null when there is no such kernel, the entity has no exact shape (box, mesh without B-rep, 2D, instance), or the
 * kernel refuses; callers then keep `orientedEntityBounds` and report `'conservative'`.
 * @invariant kernel-optional: never throws for a kernel failure
 */
export function kernelEntityBounds(e: Entity, kernel: GeometryKernel | null | undefined): Bounds | null {
  if (kernel?.shapeBounds === undefined) return null;
  const backed = e.kind === 'mesh' ? e.brep !== undefined : KERNEL_BOUNDS_KINDS.has(e.kind);
  if (!backed) return null;
  try {
    const shape = kernel.evaluate(recipeOf(e));
    const box = shape === null ? null : kernel.shapeBounds(shape);
    return box === null ? null : { min: box.min, max: box.max };
  } catch {
    return null;
  }
}

/**
 * World AABB for a correctness-relevant consumer (align, contacts, spatial filters): the kernel's tight box when `kernelEntityBounds` answers,
 * else `entityBoundsInDoc` (mesh / analytic, short of a curved surface by its chord error).
 * @invariant kernel-optional: no kernel, no exact shape or a kernel refusal -> the entityBoundsInDoc box
 */
export function exactEntityBoundsInDoc(doc: CadDocument, e: Entity, kernel: GeometryKernel | null | undefined): Bounds {
  return kernelEntityBounds(e, kernel) ?? entityBoundsInDoc(doc, e);
}
