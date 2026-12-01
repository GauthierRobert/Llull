/**
 * Scene half of the presentation look: the contact-shadow footprints (ellipses on the ground plane under each part, as screen loops) and the
 * scalars of the presentation per-pixel stage (`RasterLook`). All numbers are named here; the fixed per-pixel constants live in
 * `presentationPixels.ts` and `scene_presentation.rs`.
 * @pure
 */

import type { Vec3 } from '../../model/types';
import { elementAt } from '../../lib/elementAt';
import { minOf } from '../../lib/arrayExtrema';
import type { RasterLook } from '../../model/raster';
import type { Camera } from './camera';
import type { PresentationRequest } from './presentationRequest';
import type { Polygon3D } from './types';

/** Ambient-occlusion radius as a fraction of the shorter side of the supersampled image, and how dark a fully occluded pixel gets. */
const AO_RADIUS_FRACTION = 0.025;
const AO_STRENGTH = 0.6;
const OUTLINE_RGB: readonly [number, number, number] = [43, 43, 43];
/** Outline widths in supersampled pixels (`#2b2b2b`): breaks inside the picture, and the silhouette. */
const EDGE_WIDTH = 2;
const SILHOUETTE_WIDTH = 3;
const SHADOW_RGB: readonly [number, number, number] = [30, 32, 38];
const SHADOW_OPACITY = 0.25;
/** Box-blur radius of the contact shadows as a fraction of the AO radius. */
const SHADOW_BLUR_FRACTION = 0.5;
/** Points of a footprint ellipse, and the most footprints drawn (document order). */
const ELLIPSE_POINTS = 24;
/** The shadow ellipse reaches this multiple of the footprint's half extents, so a rim of it shows around the part. */
const SHADOW_SPREAD = 1.25;
const MAX_SHADOWS = 256;

/** `[x, y, z]` of the first non-degenerate bounds of each owner's filled faces, in first-seen order. */
type Box = { min: [number, number, number]; max: [number, number, number] };

function ownerBounds(filled: readonly Polygon3D[]): Box[] {
  const byOwner = new Map<string, Box>();
  for (const polygon of filled) {
    if (polygon.loops !== undefined) continue;
    const key = polygon.owner ?? '';
    const box = byOwner.get(key) ?? { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const v of polygon.verts) {
      for (let k = 0; k < 3; k += 1) {
        box.min[k] = Math.min(elementAt(box.min, k), elementAt(v, k));
        box.max[k] = Math.max(elementAt(box.max, k), elementAt(v, k));
      }
    }
    byOwner.set(key, box);
  }
  return [...byOwner.values()];
}

/**
 * The footprint ellipse of every part on the ground plane (the lowest point of the drawn parts), as screen loops `[x, y, z]` from `project`.
 * @invariant at most `MAX_SHADOWS` loops; a footprint without area or clipped away (perspective) is skipped
 */
export function contactShadowLoops(
  filled: readonly Polygon3D[],
  project: (verts: readonly Vec3[]) => readonly (readonly [number, number, number])[],
): (readonly [number, number, number])[][] {
  const boxes = ownerBounds(filled).filter((box) => box.max[0] > box.min[0] && box.max[1] > box.min[1]);
  if (boxes.length === 0) return [];
  const ground = minOf(boxes.map((box) => box.min[2]));
  const loops: (readonly [number, number, number])[][] = [];
  for (const box of boxes.slice(0, MAX_SHADOWS)) {
    const [cx, cy] = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2];
    const [rx, ry] = [((box.max[0] - box.min[0]) / 2) * SHADOW_SPREAD, ((box.max[1] - box.min[1]) / 2) * SHADOW_SPREAD];
    const ring: Vec3[] = Array.from({ length: ELLIPSE_POINTS }, (_, k) => {
      const angle = (k * 2 * Math.PI) / ELLIPSE_POINTS;
      return [cx + rx * Math.cos(angle), cy + ry * Math.sin(angle), ground];
    });
    const screen = project(ring);
    if (screen.length >= 3) loops.push([...screen]);
  }
  return loops;
}

/** The per-pixel scalars of `request` for a `width` × `height` (supersampled) image seen by `cam`. */
export function rasterLookOf(
  request: PresentationRequest,
  scene: {
    readonly width: number;
    readonly height: number;
    readonly cam: Camera;
    readonly orthoHalf: number;
    readonly shadowFirstLoop: number;
    readonly shadowLoopCount: number;
  },
): RasterLook {
  const { width, height, cam, orthoHalf } = scene;
  const aoRadius = AO_RADIUS_FRACTION * Math.min(width, height);
  const perspective = cam.fovDeg !== undefined;
  const scale = ((Math.min(width, height) / 2) * 0.9) / orthoHalf;
  return {
    version: 1,
    aoRadius,
    aoStrength: AO_STRENGTH,
    pixelWorld: perspective ? 0 : 1 / scale,
    focal: cam.fovDeg === undefined ? 0 : height / 2 / Math.tan((cam.fovDeg * Math.PI) / 360),
    outlineRgb: OUTLINE_RGB,
    edgeWidth: EDGE_WIDTH,
    silhouetteWidth: SILHOUETTE_WIDTH,
    shadowRgb: SHADOW_RGB,
    shadowOpacity: request.contactShadow && scene.shadowLoopCount > 0 ? SHADOW_OPACITY : 0,
    shadowBlur: Math.max(1, Math.round(aoRadius * SHADOW_BLUR_FRACTION)),
    shadowFirstLoop: scene.shadowFirstLoop,
    shadowLoopCount: scene.shadowLoopCount,
  };
}
