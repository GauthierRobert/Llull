// One gizmo drag: fixed at the press (handle, centre, camera), then pointer positions in, the delta since the press out.

import * as THREE from 'three';
import type { Vec3 } from '@core/model/types';
import { add3, dot3, normalize3, scale3, sub3 } from '@lib/vec3';
import { axisParamFromRay } from '@ui/viewModel/manipulators/manipulatorMath';
import { rayPlanePoint } from '@ui/viewModel/cage/dragMath';
import { axisVector, LAYOUT, type HandleId } from './gizmoLayout';
import {
  type GizmoDelta,
  type Point2,
  FINE_TRANSLATE,
  NO_DELTA,
  ROTATE_STEP,
  scaleFactor,
  signedAngle,
  snapValue,
  unwrapAngle,
} from './gizmoMath';
import { rayThrough, toScreen, viewDirection, type ScreenSize } from './projection';

export interface DragContext {
  readonly camera: THREE.Camera;
  readonly size: ScreenSize;
  /** Gizmo centre, render space. */
  readonly center: Vec3;
  /** World units per pixel there. */
  readonly pixel: number;
}

export interface DragSession {
  readonly handle: HandleId;
  /** Unit vector from the centre to where an arc was grabbed (the start of the sweep). */
  readonly grabbed: Vec3;
  move(x: number, y: number, shift: boolean): GizmoDelta;
}

/** Below this |cos| between the view and a ring's axis, the ring is too edge-on for a plane hit: the drag follows its screen tangent. */
const EDGE_ON = 0.25;
/** Pixels of up-right travel that double the size with the centre handle. */
const CENTER_SCALE_PX = 120;

const length2 = (v: Point2): number => Math.hypot(v[0], v[1]);

function screenDirection(from: Vec3, to: Vec3, context: DragContext): Point2 {
  const a = toScreen(new THREE.Vector3(...from), context.camera, context.size);
  const b = toScreen(new THREE.Vector3(...to), context.camera, context.size);
  const d: Point2 = [b[0] - a[0], b[1] - a[1]];
  const length = length2(d) || 1;
  return [d[0] / length, d[1] / length];
}

function scaleDrag(handle: HandleId, x0: number, y0: number, context: DragContext): DragSession['move'] {
  const { center, pixel } = context;
  const direction =
    handle.kind === 'scale'
      ? screenDirection(center, add3(center, scale3(axisVector(handle.axis), LAYOUT.scaleTo * pixel)), context)
      : null;
  return (x, y, shift) => {
    if (direction === null) {
      const factor = scaleFactor(x - x0 - (y - y0), CENTER_SCALE_PX, shift);
      return { ...NO_DELTA, scale: [factor, factor, factor] };
    }
    const factor = scaleFactor((x - x0) * direction[0] + (y - y0) * direction[1], LAYOUT.scaleTo, shift);
    const scale: [number, number, number] = [1, 1, 1];
    scale[handle.axis] = factor;
    return { ...NO_DELTA, scale };
  };
}

function translateDrag(handle: HandleId, x0: number, y0: number, context: DragContext): DragSession['move'] | null {
  const { camera, size, center } = context;
  const axis = axisVector(handle.axis);
  const press = rayThrough(x0, y0, camera, size);
  const normal = handle.kind === 'center' ? viewDirection(new THREE.Vector3(...center), camera) : axis;
  const startParam = handle.kind === 'axis' ? axisParamFromRay(center, axis, press.origin, press.direction) : null;
  const startPoint = handle.kind === 'axis' ? null : rayPlanePoint(press, center, normal);
  if (startParam === null && startPoint === null) return null;
  let last: Vec3 = [0, 0, 0];
  return (x, y, shift) => {
    const ray = rayThrough(x, y, camera, size);
    if (startPoint === null) {
      const param = axisParamFromRay(center, axis, ray.origin, ray.direction);
      if (param !== null && startParam !== null) last = scale3(axis, param - startParam);
    } else {
      const point = rayPlanePoint(ray, center, normal);
      if (point !== null) last = sub3(point, startPoint);
    }
    return { ...NO_DELTA, translate: shift ? scale3(last, FINE_TRANSLATE) : last };
  };
}

function rotateDrag(handle: HandleId, x0: number, y0: number, context: DragContext): { grabbed: Vec3; move: DragSession['move'] } {
  const { camera, size, center, pixel } = context;
  const axis = axisVector(handle.axis);
  const press = rayThrough(x0, y0, camera, size);
  const view = viewDirection(new THREE.Vector3(...center), camera);
  const edgeOn = Math.abs(dot3(view, axis)) < EDGE_ON;
  // The grabbed direction in the ring plane: where the press ray meets it, or (edge-on) the side of the ring facing the camera.
  const hit = edgeOn ? null : rayPlanePoint(press, center, axis);
  const towards = hit === null ? sub3(scale3(view, -1), scale3(axis, dot3(scale3(view, -1), axis))) : sub3(hit, center);
  const grabbed = normalize3(towards);
  const onRing = add3(center, scale3(grabbed, LAYOUT.ringRadius * pixel));
  const ahead = new THREE.Vector3(...grabbed).applyAxisAngle(new THREE.Vector3(...axis), 0.1);
  const tangent = screenDirection(onRing, add3(center, scale3([ahead.x, ahead.y, ahead.z], LAYOUT.ringRadius * pixel)), context);
  let total = 0;
  const move = (x: number, y: number, shift: boolean): GizmoDelta => {
    if (hit === null) total = ((x - x0) * tangent[0] + (y - y0) * tangent[1]) / LAYOUT.ringRadius;
    else {
      const point = rayPlanePoint(rayThrough(x, y, camera, size), center, axis);
      if (point !== null) total = unwrapAngle(total, signedAngle(grabbed, sub3(point, center), axis));
    }
    return { ...NO_DELTA, angle: shift ? snapValue(total, ROTATE_STEP) : total };
  };
  return { grabbed, move };
}

/** Null when the pointer ray cannot resolve a position for this handle (looking straight along it). */
export function startDrag(
  handle: HandleId,
  x: number,
  y: number,
  mode: 'translate' | 'rotate' | 'scale',
  context: DragContext,
): DragSession | null {
  const none: Vec3 = [0, 0, 0];
  if (mode === 'scale') return { handle, grabbed: none, move: scaleDrag(handle, x, y, context) };
  if (mode === 'rotate') return { handle, ...rotateDrag(handle, x, y, context) };
  const move = translateDrag(handle, x, y, context);
  return move === null ? null : { handle, grabbed: none, move };
}
