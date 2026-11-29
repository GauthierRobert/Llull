// Pure tile selection for a streamed mesh tile set (RV1 RV-M5): which tiles to draw this frame and which to fetch.
// Screen-space error (SSE) = geometricError * worldScale * viewportHeight / (distance * 2 tan(fov / 2)) in pixels; a tile is refined into its
// children while SSE > SSE_THRESHOLD_PX (2 px: the coarse level then deviates from the full mesh by at most about two pixels).
// Rules: a tile outside the frustum is skipped; an unloaded tile is requested and nothing below it is visited (root first, then
// progressively down); a parent is replaced by its children only when every child inside the frustum is loaded (no holes).

type Vec3Tuple = readonly [number, number, number];

export interface TileBounds {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
}

export interface ManifestTile {
  readonly id: number;
  readonly level: number;
  readonly parent: number | null;
  readonly children: readonly number[];
  readonly bounds: TileBounds;
  readonly geometricError: number;
  readonly triangles: number;
  readonly file: string;
}

export interface TileManifest {
  readonly version: 1;
  readonly key: string;
  readonly triangles: number;
  readonly bounds: TileBounds;
  readonly rootError: number;
  readonly tiles: readonly ManifestTile[];
}

/** Refine while a tile's error projects to more than this many pixels. */
const SSE_THRESHOLD_PX = 2;

export interface WorldSphere {
  readonly center: Vec3Tuple;
  readonly radius: number;
}

/** A plane `n . p + d >= 0` is the inside. */
export type Plane = readonly [number, number, number, number];

export interface TileCamera {
  readonly position: Vec3Tuple;
  /** viewportHeight / (2 tan(fov / 2)) for a perspective camera (SSE = error * factor / distance). */
  readonly pixelsPerRadian: number;
  /** Orthographic camera: pixels per world unit (distance does not matter); omitted for perspective. */
  readonly pixelsPerUnit?: number;
}

export interface TileSelection {
  /** Loaded tiles to draw. */
  readonly draw: readonly number[];
  /** Tiles to fetch, most valuable first (shallow level first, then the larger screen error). */
  readonly request: readonly number[];
}

export interface SelectInput {
  readonly manifest: TileManifest;
  readonly isLoaded: (id: number) => boolean;
  readonly sphereOf: (tile: ManifestTile) => WorldSphere;
  readonly planes: readonly Plane[];
  readonly camera: TileCamera;
  /** World size of one component unit (the instance's largest scale axis). */
  readonly worldScale: number;
  readonly thresholdPx?: number;
}

function indexTiles(manifest: TileManifest): ReadonlyMap<number, ManifestTile> {
  return new Map(manifest.tiles.map((tile) => [tile.id, tile] as const));
}

function rootTileId(manifest: TileManifest): number | undefined {
  return manifest.tiles.find((tile) => tile.parent === null)?.id;
}

/** True unless the sphere lies fully behind one plane. */
export function sphereInFrustum(sphere: WorldSphere, planes: readonly Plane[]): boolean {
  const [cx, cy, cz] = sphere.center;
  return planes.every(([nx, ny, nz, d]) => nx * cx + ny * cy + nz * cz + d >= -sphere.radius);
}

export function screenSpaceError(geometricError: number, worldScale: number, distanceToSurface: number, camera: TileCamera): number {
  if (camera.pixelsPerUnit !== undefined) return geometricError * worldScale * camera.pixelsPerUnit;
  return (geometricError * worldScale * camera.pixelsPerRadian) / Math.max(distanceToSurface, 1e-6);
}

interface Visit {
  draw: number[];
  complete: boolean;
}

export function selectTiles(input: SelectInput): TileSelection {
  const { manifest, isLoaded, sphereOf, planes, camera, worldScale } = input;
  const threshold = input.thresholdPx ?? SSE_THRESHOLD_PX;
  const byId = indexTiles(manifest);
  const wanted = new Map<number, { level: number; sse: number }>();

  const visit = (id: number): Visit => {
    const tile = byId.get(id);
    if (tile === undefined) return { draw: [], complete: true };
    const sphere = sphereOf(tile);
    if (!sphereInFrustum(sphere, planes)) return { draw: [], complete: true };
    const [cx, cy, cz] = sphere.center;
    const [px, py, pz] = camera.position;
    const surface = Math.max(Math.hypot(cx - px, cy - py, cz - pz) - sphere.radius, 0);
    const sse = screenSpaceError(tile.geometricError, worldScale, surface, camera);
    if (!isLoaded(id)) {
      wanted.set(id, { level: tile.level, sse });
      return { draw: [], complete: false };
    }
    if (tile.children.length === 0 || sse <= threshold) return { draw: [id], complete: true };
    const parts = tile.children.map(visit);
    if (parts.every((part) => part.complete)) return { draw: parts.flatMap((part) => part.draw), complete: true };
    // A child is still loading: keep this (coarser, loaded) tile instead of a half-refined set.
    return { draw: [id], complete: true };
  };

  const root = rootTileId(manifest);
  const result = root === undefined ? { draw: [], complete: true } : visit(root);
  const request = [...wanted.entries()].sort((a, b) => a[1].level - b[1].level || b[1].sse - a[1].sse).map(([id]) => id);
  return { draw: result.draw, request };
}

/** The tiles that must stay resident while `draw` is shown: the drawn tiles and every ancestor (zooming out reuses them without a hole). */
export function residentSet(manifest: TileManifest, draw: readonly number[]): Set<number> {
  const byId = indexTiles(manifest);
  const keep = new Set<number>();
  for (const start of draw) {
    for (let id: number | null | undefined = start; id !== null && id !== undefined && !keep.has(id); id = byId.get(id)?.parent)
      keep.add(id);
  }
  return keep;
}

/** Frustum planes (world space, normalised) of a column-major projection * view matrix (16 numbers). */
export function frustumPlanes(m: ArrayLike<number>): Plane[] {
  const g = (i: number): number => m[i] ?? 0;
  const rows = [
    [g(3) + g(0), g(7) + g(4), g(11) + g(8), g(15) + g(12)],
    [g(3) - g(0), g(7) - g(4), g(11) - g(8), g(15) - g(12)],
    [g(3) + g(1), g(7) + g(5), g(11) + g(9), g(15) + g(13)],
    [g(3) - g(1), g(7) - g(5), g(11) - g(9), g(15) - g(13)],
    [g(3) + g(2), g(7) + g(6), g(11) + g(10), g(15) + g(14)],
    [g(3) - g(2), g(7) - g(6), g(11) - g(10), g(15) - g(14)],
  ] as const;
  return rows.map(([a, b, c, d]) => {
    const length = Math.hypot(a, b, c) || 1;
    return [a / length, b / length, c / length, d / length] as const;
  });
}

/** Bounding sphere of tile bounds mapped through a column-major world matrix (centre transformed, radius by the largest axis scale). */
export function worldSphereOf(bounds: TileBounds, world: ArrayLike<number>): WorldSphere {
  const g = (i: number): number => world[i] ?? 0;
  const [lx, ly, lz] = [(bounds.min[0] + bounds.max[0]) / 2, (bounds.min[1] + bounds.max[1]) / 2, (bounds.min[2] + bounds.max[2]) / 2];
  const half = Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 2;
  return {
    center: [
      g(0) * lx + g(4) * ly + g(8) * lz + g(12),
      g(1) * lx + g(5) * ly + g(9) * lz + g(13),
      g(2) * lx + g(6) * ly + g(10) * lz + g(14),
    ],
    radius: half * matrixMaxScale(world),
  };
}

/** Largest axis scale of a column-major affine matrix. */
export function matrixMaxScale(world: ArrayLike<number>): number {
  const g = (i: number): number => world[i] ?? 0;
  return Math.max(Math.hypot(g(0), g(1), g(2)), Math.hypot(g(4), g(5), g(6)), Math.hypot(g(8), g(9), g(10)));
}
