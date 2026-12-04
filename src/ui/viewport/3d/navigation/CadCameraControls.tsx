// CAD navigation of the 3D view (UI only, never a command), mouse side: left drag orbits about the surface under the cursor (shift +
// middle too), middle drag (shift + left / right) pans with the grabbed point held under the cursor, right drag looks around in first
// person (and arms W A S D Q E, see CadKeyNavigation; the wheel then sets the travel speed), the wheel zooms toward the point under the
// cursor, a double-click glides to the point clicked. A press only becomes a gesture once dragged past the slop, so a click still selects.
// OrbitControls stays the `controls` every other camera writer uses (target, update, enabled, start/end events), with its own gestures
// off: this drives camera + target and calls its update(). Anchors are kept in WORLD space so a floating-origin rebase mid-drag is harmless.

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { useNavigationStore } from '@ui/store/navigationStore';
import { WALKABLE_GROUP_NAME } from './NavigationController';
import {
  focusPose,
  glidePose,
  lookAround,
  orbitAboutPivot,
  panBy,
  rayPlaneIntersection,
  retargetAtDepth,
  wheelPixels,
  zoomAbout,
  zoomScale,
} from './cadNavigationMath';
import { cameraPoseAccess } from './cameraPose';
import { pickModelSurface } from './modelPick';
import { DRAG_SLOP_PIXELS, type GestureKind, gestureOf, showPivotMarker, swallowNextClick } from './navigationPointer';

type Vec3 = [number, number, number];
type Gesture = { kind: 'orbit'; pivot: Vec3; marker: HTMLElement } | { kind: 'pan'; grab: Vec3 } | { kind: 'look' };
interface Press {
  kind: GestureKind;
  button: number;
  x: number;
  y: number;
}

/** A wheel burst at (nearly) the same cursor keeps zooming toward the same point instead of raycasting the scene per notch. */
const WHEEL_ANCHOR_SLOP_PIXELS = 3;
const WHEEL_ANCHOR_KEEP_MS = 300;
/** Double-click focus glide duration. */
const FOCUS_GLIDE_MS = 350;
/** Wheel notch during a look: travel speed x / ÷ this. */
const SPEED_STEP = 1.25;

export function CadCameraControls(): null {
  const { camera, controls, gl, scene, invalidate } = useThree();
  const connected = useThree((s) => s.events.connected as HTMLElement | null | undefined);

  useEffect(() => {
    const orbit = controls as OrbitControlsImpl | null;
    if (orbit === null) return undefined;
    const element: HTMLElement = connected ?? gl.domElement;
    const view = element.ownerDocument.defaultView ?? window;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const { toWorld, pose, apply } = cameraPoseAccess(camera, orbit, invalidate);
    const navigation = useNavigationStore.getState;

    /** Aims the raycaster through the cursor; returns the ray in world space. */
    const castRay = (clientX: number, clientY: number): { from: Vec3; direction: Vec3 } => {
      const rect = element.getBoundingClientRect();
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      camera.updateMatrixWorld();
      raycaster.setFromCamera(ndc, camera);
      const { direction } = raycaster.ray;
      return { from: toWorld(raycaster.ray.origin), direction: [direction.x, direction.y, direction.z] };
    };
    const forwardOf = (): Vec3 => {
      const forward = camera.getWorldDirection(new THREE.Vector3());
      return [forward.x, forward.y, forward.z];
    };
    /** The visible model surface under the cursor (world), or null. */
    const surfaceUnderCursor = (clientX: number, clientY: number): Vec3 | null => {
      castRay(clientX, clientY);
      const model = scene.getObjectByName(WALKABLE_GROUP_NAME);
      const hit = model === undefined ? null : pickModelSurface(model, raycaster);
      return hit === null ? null : toWorld(hit.point);
    };
    /** The surface under the cursor, or where the ray crosses the target's depth plane. */
    const pointUnderCursor = (clientX: number, clientY: number): Vec3 | null => {
      const surface = surfaceUnderCursor(clientX, clientY);
      if (surface !== null) return surface;
      const ray = castRay(clientX, clientY);
      return rayPlaneIntersection(ray.from, ray.direction, toWorld(orbit.target), forwardOf());
    };

    let press: Press | null = null;
    let gesture: Gesture | null = null;
    let last = { x: 0, y: 0 };
    let wheelAnchor: { point: Vec3; x: number; y: number; at: number } | null = null;
    let glide = 0;

    const stopGlide = (): void => {
      if (glide === 0) return;
      view.cancelAnimationFrame(glide);
      glide = 0;
      orbit.dispatchEvent({ type: 'end', target: orbit });
    };
    const startGesture = (current: Press): Gesture | null => {
      if (current.kind === 'look') return { kind: 'look' };
      const point = pointUnderCursor(current.x, current.y);
      if (point !== null) apply(retargetAtDepth(pose(), point));
      if (current.kind === 'orbit')
        return {
          kind: 'orbit',
          pivot: point ?? toWorld(orbit.target),
          marker: showPivotMarker(element.ownerDocument, current.x, current.y),
        };
      return point === null ? null : { kind: 'pan', grab: point };
    };
    const moveGesture = (active: Gesture, event: PointerEvent): void => {
      const dx = event.clientX - last.x;
      const dy = event.clientY - last.y;
      last = { x: event.clientX, y: event.clientY };
      if (active.kind === 'look') {
        apply(lookAround(pose(), dx, dy));
        return;
      }
      if (active.kind === 'orbit') {
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        apply(orbitAboutPivot(pose(), active.pivot, dx, dy, element.clientHeight, [right.x, right.y, right.z]));
        return;
      }
      const ray = castRay(event.clientX, event.clientY);
      const now = rayPlaneIntersection(ray.from, ray.direction, active.grab, forwardOf());
      if (now !== null) apply(panBy(pose(), active.grab, now));
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (press === null) return;
      if (!orbit.enabled) {
        endPress();
        return;
      }
      if (gesture === null) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_SLOP_PIXELS) return;
        gesture = startGesture(press);
        if (gesture === null) {
          endPress();
          return;
        }
        last = { x: press.x, y: press.y };
        orbit.dispatchEvent({ type: 'start', target: orbit });
      }
      moveGesture(gesture, event);
    };
    const endPress = (event?: PointerEvent): void => {
      if (press === null) return;
      const wasLook = press.button === 2;
      press = null;
      view.removeEventListener('pointermove', onPointerMove);
      view.removeEventListener('pointerup', onPointerUp, true);
      const dragged = gesture !== null;
      if (wasLook) {
        // A right drag, or a look that flew with the keys, is a gesture: its release must not open the context menu.
        if (dragged || navigation().lookTravelled) event?.stopPropagation();
        navigation().setLooking(false);
      }
      if (gesture === null) return;
      if (gesture.kind === 'orbit') gesture.marker.remove();
      gesture = null;
      swallowNextClick(view);
      orbit.dispatchEvent({ type: 'end', target: orbit });
    };
    const onPointerUp = (event: PointerEvent): void => {
      if (press !== null && event.button === press.button) endPress(event);
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (!orbit.enabled || press !== null) return;
      const kind = gestureOf(event.button, event.shiftKey);
      if (kind === null) return;
      if (event.button === 1) event.preventDefault();
      stopGlide();
      press = { kind, button: event.button, x: event.clientX, y: event.clientY };
      wheelAnchor = null;
      if (event.button === 2) navigation().setLooking(true);
      view.addEventListener('pointermove', onPointerMove);
      // Capture phase: runs before the context menu's own pointerup, so a gesture's release can be kept from opening it.
      view.addEventListener('pointerup', onPointerUp, true);
    };
    const onWheel = (event: WheelEvent): void => {
      if (!orbit.enabled) return;
      event.preventDefault();
      const pixels = wheelPixels(event.deltaY, event.deltaMode, event.ctrlKey);
      if (pixels === 0) return;
      if (navigation().looking) {
        // Unreal / Unity editor convention: the wheel during a right-drag look sets the fly speed.
        const { speedFactor, setSpeedFactor } = navigation();
        setSpeedFactor(speedFactor * (pixels < 0 ? SPEED_STEP : 1 / SPEED_STEP));
        return;
      }
      stopGlide();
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
    const onDoubleClick = (event: MouseEvent): void => {
      if (!orbit.enabled || event.button !== 0) return;
      const point = surfaceUnderCursor(event.clientX, event.clientY);
      if (point === null) return;
      stopGlide();
      const from = pose();
      const to = focusPose(from, point);
      const start = performance.now();
      orbit.dispatchEvent({ type: 'start', target: orbit });
      const step = (): void => {
        const t = (performance.now() - start) / FOCUS_GLIDE_MS;
        // Ease out: fast start, soft landing.
        const left = 1 - Math.min(t, 1);
        apply(glidePose(from, to, 1 - left * left * left));
        if (t >= 1) {
          glide = 0;
          orbit.dispatchEvent({ type: 'end', target: orbit });
        } else glide = view.requestAnimationFrame(step);
      };
      glide = view.requestAnimationFrame(step);
    };
    // Keys and other camera writers (view presets, fit) interrupt a glide.
    const onOtherStart = (): void => {
      if (glide !== 0 && press === null) {
        view.cancelAnimationFrame(glide);
        glide = 0;
      }
    };

    element.addEventListener('pointerdown', onPointerDown);
    element.addEventListener('wheel', onWheel, { passive: false });
    element.addEventListener('dblclick', onDoubleClick);
    orbit.addEventListener('start', onOtherStart);
    return () => {
      endPress();
      stopGlide();
      element.removeEventListener('pointerdown', onPointerDown);
      element.removeEventListener('wheel', onWheel);
      element.removeEventListener('dblclick', onDoubleClick);
      orbit.removeEventListener('start', onOtherStart);
    };
  }, [camera, controls, gl, scene, invalidate, connected]);

  return null;
}
