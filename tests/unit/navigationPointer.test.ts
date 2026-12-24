import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { gestureOf, isModelSurface } from '@ui/viewport/3d/navigation/navigationPointer';
import { clippingChanged, clippingRange, distanceToBounds } from '@ui/viewport/3d/clippingRange';
import { type CameraPose, FOCUS_DISTANCE_RATIO, focusPose, glidePose } from '@ui/viewport/3d/navigation/cadNavigationMath';

const hitOn = (object: THREE.Object3D): THREE.Intersection => ({ object, distance: 1, point: new THREE.Vector3() });

describe('gestureOf', () => {
  it('maps buttons and shift to orbit / pan / look', () => {
    expect(gestureOf(0, false)).toBe('orbit');
    expect(gestureOf(0, true)).toBe('pan');
    expect(gestureOf(1, false)).toBe('pan');
    expect(gestureOf(1, true)).toBe('orbit');
    expect(gestureOf(2, false)).toBe('look');
    expect(gestureOf(2, true)).toBe('pan');
    expect(gestureOf(3, false)).toBeNull();
  });
});

describe('isModelSurface', () => {
  it('accepts a drawn mesh and refuses lines, invisible materials, hidden or excluded ancestors', () => {
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    group.add(mesh);
    expect(isModelSurface(hitOn(mesh))).toBe(true);
    expect(isModelSurface(hitOn(new THREE.Line()))).toBe(false);
    expect(isModelSurface(hitOn(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ visible: false }))))).toBe(false);
    expect(
      isModelSurface(hitOn(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0 })))),
    ).toBe(false);
    group.userData['captureExclude'] = true;
    expect(isModelSurface(hitOn(mesh))).toBe(false);
    group.userData['captureExclude'] = false;
    group.visible = false;
    expect(isModelSurface(hitOn(mesh))).toBe(false);
  });
});

describe('clippingRange', () => {
  const site = { min: [-1000, -1000, -10] as const, max: [1000, 1000, 10] as const };

  it('measures the distance to a box (0 inside)', () => {
    expect(distanceToBounds([0, 0, 0], site)).toBe(0);
    expect(distanceToBounds([0, 0, 110], site)).toBe(100);
  });

  it('pushes near out towards the model when the eye is outside it, never past a twentieth of the target distance', () => {
    const range = clippingRange(50_000, [0, 0, 50_000], site);
    expect(range.near).toBe(2500);
    expect(range.far).toBeGreaterThanOrEqual(50_000 * 2000);
    // Close to the model: just short of its box.
    expect(clippingRange(1000, [0, 0, 20], site).near).toBeCloseTo(8, 9);
  });

  it('falls back to a fraction of the target distance inside the model or without bounds', () => {
    expect(clippingRange(2000, [0, 0, 0], site).near).toBe(1);
    expect(clippingRange(2000, [0, 0, 0], null)).toEqual({ near: 1, far: 4_000_000 });
  });

  it('reports a change only past 10 %', () => {
    expect(clippingChanged(null, { near: 1, far: 10 })).toBe(true);
    expect(clippingChanged({ near: 1, far: 10 }, { near: 1.05, far: 10 })).toBe(false);
    expect(clippingChanged({ near: 1, far: 10 }, { near: 1.2, far: 10 })).toBe(true);
  });
});

describe('focusPose / glidePose', () => {
  const pose: CameraPose = { position: [0, -100, 0], target: [0, 0, 0] };

  it('aims at the point and comes closer along the same view direction', () => {
    const focused = focusPose(pose, [10, 0, 0]);
    expect(focused.target).toEqual([10, 0, 0]);
    expect(focused.position[0]).toBeCloseTo(10 - 10 * FOCUS_DISTANCE_RATIO, 9);
    expect(focused.position[1]).toBeCloseTo(-100 * FOCUS_DISTANCE_RATIO, 9);
  });

  it('glides from start to end, clamped outside [0, 1]', () => {
    const to: CameraPose = { position: [0, -10, 0], target: [5, 0, 0] };
    expect(glidePose(pose, to, -1)).toEqual(pose);
    expect(glidePose(pose, to, 2)).toEqual(to);
    expect(glidePose(pose, to, 0.5).target[0]).toBeCloseTo(2.5, 9);
  });
});
