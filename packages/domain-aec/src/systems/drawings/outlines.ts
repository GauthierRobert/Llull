/**
 * True outlines (FR-S3P-36): the evaluated bodies of an object (tessellated entities: equipment shells, steel profiles, pipe parts, fittings) projected into a view as their
 * silhouette edges (a front-facing and a back-facing triangle meet), boundary edges and feature edges (dihedral angle over 35 degrees). Edges whose triangles both face away
 * are not drawn (self-hidden removal); occlusion between different objects is not computed. Deterministic: vertices are welded on a 1 / 1000 mm grid and edges keep triangle order.
 */

// @invariant display-mesh: drawing outlines are edges of the evaluated display triangles by design (a drawing is a picture; the content hash covers the boxes of the bodies, not the facets)

import { entityToTriangles } from '@core/geometry/entityTriangles';
import type { Triangle } from '@core/geometry/triangles';
import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { own } from '../shared/own';
import type { Volume } from '../spaces/volume';
import type { ViewSpec } from './model';
import { projectionOf, type Projection, type Rect } from './project';

export type Segment = readonly [Vec2, Vec2];

const FEATURE_COS = Math.cos((35 * Math.PI) / 180);
const GRID = 1000;

const key = (point: Vec3): string => `${Math.round(point[0] * GRID)},${Math.round(point[1] * GRID)},${Math.round(point[2] * GRID)}`;

function normalOf(triangle: Triangle): Vec3 | null {
  const [a, b, c] = triangle;
  const [u, v]: [Vec3, Vec3] = [
    [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
    [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
  ];
  const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length = Math.hypot(n[0], n[1], n[2]);
  return length < 1e-9 ? null : [n[0] / length, n[1] / length, n[2] / length];
}

/** Liang-Barsky clip of a segment to `rect`; null when it lies outside or has no length. */
function clipSegment(a: Vec2, b: Vec2, rect: Rect): Segment | null {
  let [t0, t1] = [0, 1];
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const tests: Array<[number, number]> = [
    [-d[0], a[0] - rect.u0],
    [d[0], rect.u1 - a[0]],
    [-d[1], a[1] - rect.v0],
    [d[1], rect.v1 - a[1]],
  ];
  for (const [p, q] of tests) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
    }
  }
  if (t1 - t0 < 1e-9) return null;
  const from: Vec2 = [a[0] + d[0] * t0, a[1] + d[1] * t0];
  const to: Vec2 = [a[0] + d[0] * t1, a[1] + d[1] * t1];
  return Math.hypot(to[0] - from[0], to[1] - from[1]) < 1e-6 ? null : [from, to];
}

interface EdgeUse {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly normals: Vec3[];
}

/** Whether `triangle` is shown: inside the window depth range, and for a section on the kept side of the cut (by its centre). */
function shown(triangle: Triangle, projection: Projection, spec: ViewSpec, window: Volume): boolean {
  const axis = projection.depthAxis;
  const depths = triangle.map((point) => point[axis]);
  const [low, high] = [minOf(depths), maxOf(depths)];
  if (high < window.min[axis] || low > window.max[axis]) return false;
  if (spec.view !== 'section') return true;
  const cutAt = spec.cutAt ?? (window.min[axis] + window.max[axis]) / 2;
  return (projection.keep * ((depths[0] as number) + (depths[1] as number) + (depths[2] as number))) / 3 >= projection.keep * cutAt;
}

/** The outline segments of the entities `entityIds` in a view, in view coordinates clipped to `rect`. */
export function outlineSegments(doc: CadDocument, entityIds: readonly string[], spec: ViewSpec, window: Volume, rect: Rect): Segment[] {
  const projection = projectionOf(spec);
  const edges = new Map<string, EdgeUse>();
  const faces = new Map<string, boolean[]>();
  for (const id of entityIds) {
    const entity = own(doc.entities, id);
    if (entity === undefined) continue;
    for (const triangle of entityToTriangles(entity, doc)) {
      const normal = normalOf(triangle);
      if (normal === null || !shown(triangle, projection, spec, window)) continue;
      const front = normal[0] * projection.viewer[0] + normal[1] * projection.viewer[1] + normal[2] * projection.viewer[2] > 0;
      for (let k = 0; k < 3; k += 1) {
        const [a, b] = [triangle[k] as Vec3, triangle[(k + 1) % 3] as Vec3];
        const [ka, kb] = [key(a), key(b)];
        if (ka === kb) continue;
        const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const use = edges.get(edgeKey) ?? { a, b, normals: [] };
        use.normals.push(normal);
        edges.set(edgeKey, use);
        faces.set(edgeKey, [...(faces.get(edgeKey) ?? []), front]);
      }
    }
  }
  const out: Segment[] = [];
  for (const [edgeKey, use] of edges) {
    const fronts = faces.get(edgeKey) as boolean[];
    const [first, second] = [use.normals[0] as Vec3, use.normals[1]];
    let drawn: boolean;
    if (second === undefined || use.normals.length > 2) drawn = fronts.some(Boolean);
    else if (fronts[0] !== fronts[1]) drawn = true;
    else drawn = fronts[0] === true && first[0] * second[0] + first[1] * second[1] + first[2] * second[2] < FEATURE_COS;
    if (!drawn) continue;
    const project = (point: Vec3): Vec2 => [projection.uSign * point[projection.uAxis], point[projection.vAxis]];
    const clipped = clipSegment(project(use.a), project(use.b), rect);
    if (clipped !== null) out.push(clipped);
  }
  return out;
}
