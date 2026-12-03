// Exploded-view slider preview as a pure translation (09 EXP, TR-EXP-13). The renderers draw placements at the committed scale; while the
// Distance slider moves, each exploded body is shifted by `offset × (shown scale − drawn scale)` straight into its transform (a wrapper
// group's position, or the translation column of its instance matrix). Nothing is re-rendered, re-grouped or re-tessellated per tick.

import { useEffect, useLayoutEffect } from 'react';
import type * as THREE from 'three';
import type { EntityId, Vec3 } from '@core/model/types';
import { useStore } from '@ui/store';
import { useExplodePreviewStore } from '@ui/store/explodePreviewStore';

/** Shift of every exploded body per unit of offset: shown scale (slider, else the document) minus the scale already drawn. */
export function previewShiftFactor(): number {
  const { previewScale, renderedScale } = useExplodePreviewStore.getState();
  const documentScale = useStore.getState().document.activeExplodedView?.scale ?? 1;
  return (previewScale ?? documentScale) - renderedScale;
}

/** Translation to add to `id` now, or undefined when it does not move. */
export function previewShift(id: EntityId, factor = previewShiftFactor()): Vec3 | undefined {
  if (factor === 0) return undefined;
  const offset = useExplodePreviewStore.getState().renderedOffsets.get(id);
  return offset === undefined ? undefined : [offset[0] * factor, offset[1] * factor, offset[2] * factor];
}

/** Calls `apply` whenever the preview or the drawn explode changes (and once on mount, before paint). */
export function usePreviewShift(apply: () => void): void {
  useLayoutEffect(apply, [apply]);
  useEffect(() => {
    // Again once subscribed: the drawn explode is published by the parent after this child's layout effect ran.
    apply();
    return useExplodePreviewStore.subscribe(apply);
  }, [apply]);
}

/** Translations of the instance matrices as their writer left them (restored before each new shift), per mesh. */
const baseTranslations = new WeakMap<THREE.InstancedMesh, Float32Array>();

/** Forgets the recorded translations of `mesh`: call right after its writer refilled `instanceMatrix`. */
export function resetInstanceShift(mesh: THREE.InstancedMesh): void {
  baseTranslations.delete(mesh);
}

/**
 * Adds the preview shift of `idAt(slot)` to the translation of each of the `mesh.count` slots, from the translations the writer left.
 * Bounds are refreshed so culling and three's own raycast follow the moved instances.
 */
export function applyInstanceShift(mesh: THREE.InstancedMesh, idAt: (slot: number) => EntityId | undefined): void {
  const array = mesh.instanceMatrix.array as Float32Array;
  const factor = previewShiftFactor();
  let base = baseTranslations.get(mesh);
  if (base === undefined) {
    if (factor === 0) return;
    base = new Float32Array(mesh.count * 3);
    for (let slot = 0; slot < mesh.count; slot++) base.set(array.subarray(slot * 16 + 12, slot * 16 + 15), slot * 3);
    baseTranslations.set(mesh, base);
  }
  const slots = Math.min(mesh.count, base.length / 3);
  for (let slot = 0; slot < slots; slot++) {
    const id = idAt(slot);
    const shift = id === undefined ? undefined : previewShift(id, factor);
    const at = slot * 16 + 12;
    array[at] = (base[slot * 3] ?? 0) + (shift?.[0] ?? 0);
    array[at + 1] = (base[slot * 3 + 1] ?? 0) + (shift?.[1] ?? 0);
    array[at + 2] = (base[slot * 3 + 2] ?? 0) + (shift?.[2] ?? 0);
  }
  if (factor === 0) baseTranslations.delete(mesh);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.computeBoundingBox();
}
