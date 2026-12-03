/**
 * World volume of a space and the membership tests of an object extent against it (FR-S3P-22).
 * @invariant a prism is tested in plan by point-in-polygon; its `overlap` is conservative (AABB of the prism against the AABB of the object), `inside` tests the four footprint corners and the z range
 */

import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { pointInPolygon } from '@lib/polygon';
import { placementOf } from '../coordinates/placement';
import type { Space } from './model';
import { corridorPieces, coveredBy, penetrationDepth, pieceContains, polygonPieces, rectangleOf, type Piece } from './pieces';

export const EPSILON_MM = 1e-6;

/** Axis-aligned extent, mm. */
export interface Extent {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** The world volume of a space: its extent and, for a prism, the plan polygon. */
export interface Volume extends Extent {
  readonly polygon?: readonly Vec2[];
  /** Convex plan pieces whose union is the footprint (a path corridor, the triangles of a prism, a rotated box); absent for an axis-aligned box. */
  readonly pieces?: readonly Piece[];
}

export const centreOf = (extent: Extent): Vec3 => [
  (extent.min[0] + extent.max[0]) / 2,
  (extent.min[1] + extent.max[1]) / 2,
  (extent.min[2] + extent.max[2]) / 2,
];

/** Volume of the shape of a fixed space. */
function shapeVolume(space: Space): Volume | null {
  const shape = space.shape;
  if (shape === undefined) return null;
  if ('box' in shape) return shape.box;
  if ('path' in shape) {
    const { polyline, width, zMin, zMax } = shape.path;
    const pieces = corridorPieces(polyline, width);
    const points = pieces.flat();
    return {
      min: [minOf(points.map((p) => p[0])), minOf(points.map((p) => p[1])), zMin],
      max: [maxOf(points.map((p) => p[0])), maxOf(points.map((p) => p[1])), zMax],
      pieces,
    };
  }
  const { polygon, zMin, zMax } = shape.prism;
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  const pieces = polygonPieces(polygon);
  return { min: [minOf(xs), minOf(ys), zMin], max: [maxOf(xs), maxOf(ys), zMax], polygon, ...(pieces.length === 0 ? {} : { pieces }) };
}

/** Volume of an attached space from the current placement of its host (a box on the axes, a prism when the host is turned off-axis); null when the host is gone. */
function attachedVolume(doc: CadDocument, space: Space): Volume | null {
  const attachment = space.attachedTo;
  if (attachment === undefined) return null;
  const host = placementOf(doc, attachment.objectId);
  if (host === null) return null;
  const [cos, sin] = [Math.cos(host.angle), Math.sin(host.angle)];
  const rotate = (x: number, y: number): Vec2 => [host.point[0] + cos * x - sin * y, host.point[1] + sin * x + cos * y];
  const [ox, oy, oz] = attachment.offset;
  const [dx, dy, dz] = attachment.size;
  const zMin = host.point[2] + oz;
  const corners = [
    rotate(ox - dx / 2, oy - dy / 2),
    rotate(ox + dx / 2, oy - dy / 2),
    rotate(ox + dx / 2, oy + dy / 2),
    rotate(ox - dx / 2, oy + dy / 2),
  ];
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const extent: Extent = { min: [minOf(xs), minOf(ys), zMin], max: [maxOf(xs), maxOf(ys), zMin + dz] };
  const onAxes = Math.abs(sin * cos) < 1e-12;
  return onAxes ? extent : { ...extent, polygon: corners, pieces: [corners] };
}

/** The current world volume of `space`; null when it is attached to an object that no longer exists. */
export const volumeOf = (doc: CadDocument, space: Space): Volume | null =>
  space.attachedTo === undefined ? shapeVolume(space) : attachedVolume(doc, space);

const insideZ = (volume: Volume, z: number): boolean => z >= volume.min[2] - EPSILON_MM && z <= volume.max[2] + EPSILON_MM;

/** True when the point lies in the volume (boundary included for boxes). */
export function containsPoint(volume: Volume, point: Vec3): boolean {
  if (!insideZ(volume, point[2])) return false;
  if (volume.pieces !== undefined) return volume.pieces.some((piece) => pieceContains(piece, [point[0], point[1]]));
  if (volume.polygon !== undefined) return pointInPolygon([point[0], point[1]], volume.polygon);
  return (
    point[0] >= volume.min[0] - EPSILON_MM &&
    point[0] <= volume.max[0] + EPSILON_MM &&
    point[1] >= volume.min[1] - EPSILON_MM &&
    point[1] <= volume.max[1] + EPSILON_MM
  );
}

/** Positive-volume overlap of the extents; a footprint made of convex pieces is tested exactly (penetration depth of a piece into the extent rectangle > minDepth). */
export function overlaps(volume: Volume, extent: Extent, minDepthMm: number = EPSILON_MM): boolean {
  const depth = (axis: number): number =>
    Math.min(volume.max[axis] as number, extent.max[axis] as number) - Math.max(volume.min[axis] as number, extent.min[axis] as number);
  if (depth(2) <= minDepthMm) return false;
  if (volume.pieces === undefined) return depth(0) > minDepthMm && depth(1) > minDepthMm;
  const rectangle = rectangleOf(extent.min, extent.max);
  const [x0, y0, x1, y1] = [extent.min[0] as number, extent.min[1] as number, extent.max[0] as number, extent.max[1] as number];
  return volume.pieces.some((piece) => {
    // bounding-box early-out: a piece whose box is clear of the rectangle by more than the depth cannot penetrate it
    const xs = piece.map((point) => point[0]);
    const ys = piece.map((point) => point[1]);
    if (maxOf(xs) - x0 <= minDepthMm || x1 - minOf(xs) <= minDepthMm || maxOf(ys) - y0 <= minDepthMm || y1 - minOf(ys) <= minDepthMm)
      return false;
    return penetrationDepth(piece, rectangle) > minDepthMm;
  });
}

/** The extent lies fully in the volume (a footprint of convex pieces: the extent rectangle minus the union of the pieces has no area; else footprint corners in the polygon). */
export function containsExtent(volume: Volume, extent: Extent): boolean {
  if (volume.polygon === undefined && volume.pieces === undefined)
    return [0, 1, 2].every(
      (axis) =>
        (extent.min[axis] as number) >= (volume.min[axis] as number) - EPSILON_MM &&
        (extent.max[axis] as number) <= (volume.max[axis] as number) + EPSILON_MM,
    );
  if (extent.min[2] < volume.min[2] - EPSILON_MM || extent.max[2] > volume.max[2] + EPSILON_MM) return false;
  if (volume.pieces !== undefined) return coveredBy(rectangleOf(extent.min, extent.max), volume.pieces);
  const [x0, y0, x1, y1] = [extent.min[0], extent.min[1], extent.max[0], extent.max[1]];
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ].every((corner) => pointInPolygon([corner[0] as number, corner[1] as number], volume.polygon as readonly Vec2[]));
}

export type MembershipRule = 'centroid' | 'overlap' | 'inside';

/** `{ id, name, kind, centre, min, max }` of a space with its current world volume (the `data.space` of the space commands). */
export const spaceSummary = (space: Space, volume: Extent): Record<string, unknown> => ({
  id: space.id,
  name: space.name,
  kind: space.kind,
  centre: centreOf(volume),
  min: volume.min,
  max: volume.max,
});
