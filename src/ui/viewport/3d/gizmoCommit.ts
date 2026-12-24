// Finished gizmo drag → the command + params of the transform, or null when nothing changed (incl. a snap-back).

import type { GizmoMode } from '@ui/store';

export type Xyz = { readonly x: number; readonly y: number; readonly z: number };

/** Translation (Vector3) or rotation (Euler, radians) delta. */
export function computeDelta(prev: Xyz, next: Xyz): [number, number, number] {
  return [next.x - prev.x, next.y - prev.y, next.z - prev.z];
}

/**
 * The uniform factor a scale drag stands for: the axis that moved furthest from 1 (the dragged handle; all three for the centre
 * handle). scale_entity is uniform, so the gizmo is held uniform to it while dragging and commits exactly what it shows.
 */
export function uniformScaleFactor(scale: Xyz): number {
  return [scale.x, scale.y, scale.z].reduce((best, axis) => (Math.abs(axis - 1) > Math.abs(best - 1) ? axis : best), 1);
}

/** Deltas below this length are drags that did not move anything. */
const MIN_DELTA = 1e-6;

const isNegligible = (delta: readonly [number, number, number]): boolean => Math.hypot(delta[0], delta[1], delta[2]) < MIN_DELTA;

export interface GizmoTransform {
  readonly position: Xyz;
  readonly rotation: Xyz;
  readonly scale: Xyz;
}

export type GizmoCommit =
  | { readonly name: 'move_entities'; readonly params: { ids: string[]; delta: [number, number, number] } }
  | { readonly name: 'rotate_entity'; readonly params: { id: string; delta: [number, number, number] } }
  | { readonly name: 'scale_entity'; readonly params: { id: string; factor: number } };

/** Hint for a translate drag that grid snap returned to its start (`rawEnd` moved, nothing committed); else null. */
export function snapBackHint(
  start: Xyz,
  rawEnd: Xyz,
  committed: boolean,
  snapApplied: boolean,
  gridStep: number,
  units: string,
): string | null {
  if (committed || !snapApplied || isNegligible(computeDelta(start, rawEnd))) return null;
  return `Snapped back to grid (Snap on, step ${gridStep} ${units}) — turn Snap off for finer moves.`;
}

/** `end` is after any snapping. Several ids (a multi-selection) only move: rotate / scale are single-entity commands. */
export function gizmoDragCommit(
  mode: GizmoMode,
  target: string | readonly string[],
  start: GizmoTransform,
  end: GizmoTransform,
): GizmoCommit | null {
  const ids = typeof target === 'string' ? [target] : [...target];
  const [id] = ids;
  if (id === undefined || (mode !== 'translate' && ids.length > 1)) return null;
  if (mode === 'translate') {
    const delta = computeDelta(start.position, end.position);
    return isNegligible(delta) ? null : { name: 'move_entities', params: { ids, delta } };
  }
  if (mode === 'rotate') {
    const delta = computeDelta(start.rotation, end.rotation);
    return isNegligible(delta) ? null : { name: 'rotate_entity', params: { id, delta } };
  }
  const previous = uniformScaleFactor(start.scale);
  const next = uniformScaleFactor(end.scale);
  const factor = previous > 0 ? next / previous : next;
  if (Math.abs(factor - 1) < MIN_DELTA || factor <= 0) return null;
  return { name: 'scale_entity', params: { id, factor } };
}
