// Where each handle of the transform gizmo sits, in pixels around its centre (world axes). The renderer and the hit test read the same
// numbers, so what is drawn is what is grabbed. Pure.

import type { GizmoMode } from '@ui/store';
import type { Vec3 } from '@core/model/types';

export type AxisIndex = 0 | 1 | 2;
type HandleKind = 'axis' | 'plane' | 'center' | 'arc' | 'scale';

export interface HandleId {
  readonly kind: HandleKind;
  /** The axis moved / scaled / turned about; for a plane, its normal. 0 for the centre. */
  readonly axis: AxisIndex;
}

export const LAYOUT = {
  axisFrom: 18,
  axisTo: 94,
  head: 21,
  headRadius: 7.5,
  radius: 2.1,
  planeNear: 27,
  planeFar: 45,
  centerRadius: 6.5,
  ringRadius: 82,
  /** Gap left at each end of a rotate arc, radians. */
  arcGap: 0.12,
  scaleTo: 82,
  knob: 6.5,
} as const;

const AXIS_INDICES: readonly AxisIndex[] = [0, 1, 2];

export const axisVector = (axis: AxisIndex): Vec3 => [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];

const otherAxes = (axis: AxisIndex): readonly [AxisIndex, AxisIndex] => (axis === 0 ? [1, 2] : axis === 1 ? [2, 0] : [0, 1]);

/** How the camera looks at the gizmo: what turns towards it and what is too foreshortened to use. */
export interface Facing {
  /** Per axis, +1 when its positive direction points towards the camera. */
  readonly signs: readonly [number, number, number];
  /** Axis seen end-on (its arrow would be a dot). */
  readonly endOn: readonly [boolean, boolean, boolean];
  /** Plane (by normal) seen edge-on. */
  readonly edgeOn: readonly [boolean, boolean, boolean];
}

/** `view` = unit direction from the camera to the gizmo. @pure */
export function facingOf(view: Vec3): Facing {
  const per = <T>(f: (v: number) => T): [T, T, T] => [f(view[0]), f(view[1]), f(view[2])];
  return { signs: per((v) => (v > 0 ? -1 : 1)), endOn: per((v) => Math.abs(v) > 0.985), edgeOn: per((v) => Math.abs(v) < 0.18) };
}

export const facingKey = (f: Facing): string => [...f.signs, ...f.endOn, ...f.edgeOn].map(Number).join(',');

export interface HandleShape {
  readonly id: HandleId;
  /** line: polyline; area: closed polygon; disc: centre point. Pixel offsets from the gizmo centre. */
  readonly type: 'line' | 'area' | 'disc';
  readonly points: readonly Vec3[];
}

const scaled = (axis: AxisIndex, length: number): Vec3 => {
  const v = axisVector(axis);
  return [v[0] * length, v[1] * length, v[2] * length];
};

/** Point of the rotate arc about `axis` at angle `t` (0..π/2) within the quadrant facing the camera. @pure */
export function arcPoint(axis: AxisIndex, t: number, facing: Facing, radius: number = LAYOUT.ringRadius): Vec3 {
  const [b, c] = otherAxes(axis);
  const point: [number, number, number] = [0, 0, 0];
  point[b] = Math.cos(t) * radius * facing.signs[b];
  point[c] = Math.sin(t) * radius * facing.signs[c];
  return point;
}

function arcShape(axis: AxisIndex, facing: Facing): HandleShape {
  const from = LAYOUT.arcGap;
  const span = Math.PI / 2 - 2 * LAYOUT.arcGap;
  const points = Array.from({ length: 13 }, (_, i) => arcPoint(axis, from + (span * i) / 12, facing));
  return { id: { kind: 'arc', axis }, type: 'line', points };
}

function planeShape(axis: AxisIndex): HandleShape {
  const [b, c] = otherAxes(axis);
  const corner = (u: number, v: number): Vec3 => {
    const point: [number, number, number] = [0, 0, 0];
    point[b] = u;
    point[c] = v;
    return point;
  };
  const { planeNear: near, planeFar: far } = LAYOUT;
  return {
    id: { kind: 'plane', axis },
    type: 'area',
    points: [corner(near, near), corner(far, near), corner(far, far), corner(near, far)],
  };
}

const center: HandleShape = { id: { kind: 'center', axis: 0 }, type: 'disc', points: [[0, 0, 0]] };

/** The grabbable handles of `mode`, in pick priority. @pure */
export function handleShapes(mode: GizmoMode, facing: Facing): HandleShape[] {
  if (mode === 'rotate') return AXIS_INDICES.map((axis) => arcShape(axis, facing));
  const stalk = (axis: AxisIndex): HandleShape => ({
    id: { kind: mode === 'scale' ? 'scale' : 'axis', axis },
    type: 'line',
    points: [scaled(axis, LAYOUT.axisFrom), scaled(axis, mode === 'scale' ? LAYOUT.scaleTo : LAYOUT.axisTo)],
  });
  const stalks = AXIS_INDICES.filter((axis) => !facing.endOn[axis]).map(stalk);
  const planes = mode === 'translate' ? AXIS_INDICES.filter((axis) => !facing.edgeOn[axis]).map(planeShape) : [];
  return [center, ...planes, ...stalks];
}

export const sameHandle = (a: HandleId | null, b: HandleId | null): boolean =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.axis === b.axis);
