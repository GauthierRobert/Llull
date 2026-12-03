// CAD navigation of the 3D view (UI only, never a command): left drag orbits about the surface under the cursor (shift + middle too),
// right / middle drag pans with the grabbed point held under the cursor, the wheel zooms toward the point under the cursor.
// OrbitControls stays the `controls` every other camera writer uses (target, update, enabled, start/end events), with its own gestures
// off: this drives camera + target and calls its update(). Anchors are kept in WORLD space so a floating-origin rebase mid-drag is harmless.

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useStore } from '@ui/store';
import { isClippedAway } from '../review/activeClipPlanes';
import { WALKABLE_GROUP_NAME } from './NavigationController';
import {
  type CameraPose,
  orbitAboutPivot,
  panBy,
  rayPlaneIntersection,
  retargetAtDepth,
  wheelPixels,
  zoomAbout,
  zoomScale,
} from './cadNavigationMath';

type Vec3 = [number, number, number];
type Gesture = { kind: 'orbit'; pivot: Vec3 } | { kind: 'pan'; grab: Vec3 };

/** A wheel burst at (nearly) the same cursor keeps zooming toward the same point instead of raycasting the scene per notch. */
const WHEEL_ANCHOR_SLOP_PIXELS = 3;
const WHEEL_ANCHOR_KEEP_MS = 300;

function isVisibleChain(object: THREE.Object3D | null): boolean {
  for (let node = object; node !== null; node = node.parent) if (!node.visible) return false;
  return true;
}

function gestureOf(event: PointerEvent): Gesture['kind'] | null {
  if (event.button === 0) return event.shiftKey ? 'pan' : 'orbit';
  if (event.button === 1) return event.shiftKey ? 'orbit' : 'pan';
  if (event.button === 2) return 'pan';
  return null;
}

export function CadCameraControls(): null {
  const { camera, controls, gl, scene, invalidate } = useThree();
  const connected = useThree((s) => s.events.connected as HTMLElement | null | undefined);

  useEffect(() => {
    const orbit = controls as OrbitControlsImpl | null;
    if (orbit === null) return undefined;
    const element: HTMLElement = connected ?? gl.domElement;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const origin = (): Vec3 => {
      const [x, y, z] = useStore.getState().renderOrigin;
      return [x, y, z];
    };
    const toWorld = (v: THREE.Vector3): Vec3 => {
      const o = origin();
      return [v.x + o[0], v.y + o[1], v.z + o[2]];
    };
    const pose = (): CameraPose => ({ position: toWorld(camera.position), target: toWorld(orbit.target) });
    const apply = (next: CameraPose): void => {
      const o = origin();
      camera.position.set(next.position[0] - o[0], next.position[1] - o[1], next.position[2] - o[2]);
      orbit.target.set(next.target[0] - o[0], next.target[1] - o[1], next.target[2] - o[2]);
      camera.up.set(0, 0, 1);
      camera.lookAt(orbit.target);
      orbit.update();
      invalidate();
    };
    /** Aims the raycaster through the cursor; returns the ray in world space. */
    const castRay = (clientX: number, clientY: number): { from: Vec3; direction: Vec3 } => {
      const rect = element.getBoundingClientRect();
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      camera.updateMatrixWorld();
      raycaster.setFromCamera(ndc, camera);
      const { direction } = raycaster.ray;
      return { from: toWorld(raycaster.ray.origin), direction: [direction.x, direction.y, direction.z] };
    };
    /** The visible model surface under the cursor (world), or where the ray crosses the target's depth plane. */
    const pointUnderCursor = (clientX: number, clientY: number): Vec3 | null => {
      const ray = castRay(clientX, clientY);
      const model = scene.getObjectByName(WALKABLE_GROUP_NAME);
      if (model !== undefined) {
        for (const hit of raycaster.intersectObject(model, true)) {
          if ((hit.object as THREE.Mesh).isMesh === true && isVisibleChain(hit.object) && !isClippedAway(hit.point))
            return toWorld(hit.point);
        }
      }
      const forward = camera.getWorldDirection(new THREE.Vector3());
      return rayPlaneIntersection(ray.from, ray.direction, toWorld(orbit.target), [forward.x, forward.y, forward.z]);
    };

    let gesture: Gesture | null = null;
    let last = { x: 0, y: 0 };
    let wheelAnchor: { point: Vec3; x: number; y: number; at: number } | null = null;

    const onPointerMove = (event: PointerEvent): void => {
      if (gesture === null) return;
      if (!orbit.enabled) {
        endGesture();
        return;
      }
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last = { x: event.clientX, y: event.clientY };
      if (gesture.kind === 'orbit') {
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        apply(orbitAboutPivot(pose(), gesture.pivot, dx, dy, element.clientHeight, [right.x, right.y, right.z]));
        return;
      }
      const ray = castRay(event.clientX, event.clientY);
      const forward = camera.getWorldDirection(new THREE.Vector3());
      const now = rayPlaneIntersection(ray.from, ray.direction, gesture.grab, [forward.x, forward.y, forward.z]);
      if (now !== null) apply(panBy(pose(), gesture.grab, now));
    };
    const endGesture = (): void => {
      if (gesture === null) return;
      gesture = null;
      element.ownerDocument.removeEventListener('pointermove', onPointerMove);
      element.ownerDocument.removeEventListener('pointerup', onPointerUp);
      orbit.dispatchEvent({ type: 'end', target: orbit });
    };
    const onPointerUp = (): void => endGesture();
    const onPointerDown = (event: PointerEvent): void => {
      if (!orbit.enabled || gesture !== null) return;
      const kind = gestureOf(event);
      if (kind === null) return;
      if (event.button === 1) event.preventDefault();
      const point = pointUnderCursor(event.clientX, event.clientY);
      if (point !== null) apply(retargetAtDepth(pose(), point));
      if (kind === 'orbit') gesture = { kind, pivot: point ?? toWorld(orbit.target) };
      else if (point !== null) gesture = { kind, grab: point };
      else return;
      last = { x: event.clientX, y: event.clientY };
      wheelAnchor = null;
      element.ownerDocument.addEventListener('pointermove', onPointerMove);
      element.ownerDocument.addEventListener('pointerup', onPointerUp);
      orbit.dispatchEvent({ type: 'start', target: orbit });
    };
    const onWheel = (event: WheelEvent): void => {
      if (!orbit.enabled) return;
      event.preventDefault();
      const pixels = wheelPixels(event.deltaY, event.deltaMode, event.ctrlKey);
      if (pixels === 0) return;
      const now = performance.now();
      const reuse =
        wheelAnchor !== null &&
        now - wheelAnchor.at < WHEEL_ANCHOR_KEEP_MS &&
        Math.hypot(event.clientX - wheelAnchor.x, event.clientY - wheelAnchor.y) <= WHEEL_ANCHOR_SLOP_PIXELS;
      const anchor = reuse && wheelAnchor !== null ? wheelAnchor.point : pointUnderCursor(event.clientX, event.clientY);
      if (anchor === null) return;
      if (!reuse) apply(retargetAtDepth(pose(), anchor));
      wheelAnchor = { point: anchor, x: event.clientX, y: event.clientY, at: now };
      orbit.dispatchEvent({ type: 'start', target: orbit });
      apply(zoomAbout(pose(), anchor, zoomScale(pixels)));
      orbit.dispatchEvent({ type: 'end', target: orbit });
    };

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      endGesture();
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('wheel', onWheel);
    };
  }, [camera, controls, gl, scene, invalidate, connected]);

  return null;
}
