import { describe, expect, it } from 'vitest';
import {
  frustumPlanes,
  residentSet,
  screenSpaceError,
  selectTiles,
  sphereInFrustum,
  worldSphereOf,
  type ManifestTile,
  type Plane,
  type TileManifest,
} from '@ui/viewport/3d/links/tileSelect';

function tile(id: number, parent: number | null, children: number[], x: number, error: number): ManifestTile {
  return {
    id,
    level: parent === null ? 0 : 1,
    parent,
    children,
    bounds: { min: [x, 0, 0], max: [x + 10, 10, 10] },
    geometricError: error,
    triangles: 100,
    file: `${id}.bin`,
  };
}

/** root 0 (error 1) with two leaves 1 (x 0..10) and 2 (x 10..20). */
const manifest: TileManifest = {
  version: 1,
  key: 'k'.repeat(64),
  triangles: 200,
  bounds: { min: [0, 0, 0], max: [20, 10, 10] },
  rootError: 1,
  tiles: [tile(0, null, [1, 2], 0, 1), tile(1, 0, [], 0, 0), tile(2, 0, [], 10, 0)],
};

const everything: Plane[] = [];
const camera = { position: [10, 5, 100] as const, pixelsPerRadian: 1000 };
const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const sphereOf = (t: ManifestTile): ReturnType<typeof worldSphereOf> => worldSphereOf(t.bounds, world);
const base = { manifest, sphereOf, planes: everything, camera, worldScale: 1 };

describe('selectTiles', () => {
  it('requests the root first when nothing is loaded', () => {
    expect(selectTiles({ ...base, isLoaded: () => false })).toEqual({ draw: [], request: [0] });
  });

  it('draws the root when its error is under the threshold', () => {
    const far = { ...camera, position: [10, 5, 1e6] as const };
    expect(selectTiles({ ...base, camera: far, isLoaded: (id) => id === 0 })).toEqual({ draw: [0], request: [] });
  });

  it('refines near the camera: requests the children and keeps the loaded parent (no hole)', () => {
    const result = selectTiles({ ...base, isLoaded: (id) => id === 0 });
    expect(result.draw).toEqual([0]);
    expect([...result.request].sort()).toEqual([1, 2]);
  });

  it('swaps the parent for its children only once all of them are loaded', () => {
    expect(selectTiles({ ...base, isLoaded: (id) => id !== 2 }).draw).toEqual([0]);
    expect(selectTiles({ ...base, isLoaded: () => true }).draw).toEqual([1, 2]);
  });

  it('culls tiles outside the frustum and does not wait for them', () => {
    // Keep x <= 0 (conservative sphere test): tile 2 (x 10..20) is out, tile 1 (x 0..10) straddles.
    const left: Plane[] = [[-1, 0, 0, 0]];
    const result = selectTiles({ ...base, planes: left, isLoaded: (id) => id !== 2 });
    expect(result.draw).toEqual([1]);
    expect(result.request).toEqual([]);
  });

  it('does not draw a tile that is not loaded and has no loaded ancestor', () => {
    expect(selectTiles({ ...base, isLoaded: (id) => id === 1 }).draw).toEqual([]);
  });

  it('applies the world scale to the error', () => {
    const far = { ...camera, position: [10, 5, 2000] as const };
    // error 1 * 1000 px/rad / ~1990 = 0.5 px: coarse; scaled x10 -> 5 px: refine
    expect(selectTiles({ ...base, camera: far, isLoaded: () => true }).draw).toEqual([0]);
    expect(selectTiles({ ...base, camera: far, worldScale: 10, isLoaded: () => true }).draw).toEqual([1, 2]);
  });
});

describe('screenSpaceError', () => {
  it('is error * pixelsPerRadian / distance for perspective and error * pixelsPerUnit for orthographic', () => {
    expect(screenSpaceError(2, 1, 100, { position: [0, 0, 0], pixelsPerRadian: 1000 })).toBeCloseTo(20);
    expect(screenSpaceError(2, 3, 100, { position: [0, 0, 0], pixelsPerRadian: 0, pixelsPerUnit: 5 })).toBeCloseTo(30);
  });
});

describe('frustum helpers', () => {
  it('derives planes from an identity clip matrix and tests spheres', () => {
    const planes = frustumPlanes([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(sphereInFrustum({ center: [0, 0, 0], radius: 0.1 }, planes)).toBe(true);
    expect(sphereInFrustum({ center: [5, 0, 0], radius: 1 }, planes)).toBe(false);
    expect(sphereInFrustum({ center: [1.5, 0, 0], radius: 1 }, planes)).toBe(true);
  });

  it('maps bounds through a scaled, translated matrix', () => {
    const scaled = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 100, 0, 0, 1];
    const sphere = worldSphereOf({ min: [0, 0, 0], max: [10, 10, 10] }, scaled);
    expect(sphere.center).toEqual([110, 10, 10]);
    expect(sphere.radius).toBeCloseTo(Math.hypot(10, 10, 10));
  });

  it('keeps the drawn tiles and their ancestors resident', () => {
    expect([...residentSet(manifest, [1])].sort()).toEqual([0, 1]);
  });
});
