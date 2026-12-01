/**
 * Elements along a CURVED face of a part (UNSTRUCTURED_SPEC §17): the smooth facet group nearest to a `facesNear` point, matched to the mesh by
 * distance (the display tessellation's chord error is not stored, so it is bounded through the median element edge).
 */

// @invariant smooth-group: grown from the facet nearest to the point across facet edges whose neighbouring normals differ by less than SMOOTH_ANGLE_DEG; a fillet / chamfer edge stops it
// @invariant chord-bound: a boundary mesh face belongs to the group when its three corners lie within CHORD_EDGES median element edges of the group and its normal agrees with the nearest facet; a face between CHORD_EDGES and 2 x CHORD_EDGES is ambiguous and refused
// @invariant refusals: a point farther than FACE_REACH_EDGES median edges, a point equally near two faces, a group that is the whole surface of the part
import type { Triangle } from '@core/geometry/triangleQueries';
import { closestPointOnTriangle } from '@core/geometry/triangleQueries';
import type { Vec3 } from '@core/model/types';
import { cross3, distance3, dot3, normalize3, sub3 } from '@lib/vec3';
import { quantizedKey } from '@lib/quantize';
import { maxOf, minOf } from '@lib/arrayExtrema';

/** Dihedral angle (degrees) below which a neighbouring facet continues the curved face. */
export const SMOOTH_ANGLE_DEG = 35;
/** Largest distance of the point from the face, in median element edges. */
const FACE_REACH_EDGES = 3;
/** Distance of a mesh corner from the display facets (the chord error bound), in median element edges. */
export const CHORD_EDGES = 0.25;
/** Relative (to the part extent) distance difference below which two faces are equally near. */
const TIE = 1e-3;
const VERTEX_UNIT = 1e-6;

interface CurvedFaceInput {
  readonly triangles: readonly Triangle[];
  /** Distance of the point to each facet. */
  readonly distances: readonly number[];
  readonly seed: number;
  readonly point: Vec3;
  readonly scale: number;
  /** Median element edge, document units. */
  readonly edge: number;
  readonly boundary: readonly { readonly element: number; readonly corners: readonly number[] }[];
  readonly position: (node: number) => Vec3;
}

const centroidOf = ([a, b, c]: readonly [Vec3, Vec3, Vec3]): Vec3 => [
  (a[0] + b[0] + c[0]) / 3,
  (a[1] + b[1] + c[1]) / 3,
  (a[2] + b[2] + c[2]) / 3,
];

const normalOf = ([a, b, c]: Triangle): Vec3 => normalize3(cross3(sub3(b, a), sub3(c, a)));

/** Facets connected to `seed` through shared edges at a neighbouring-normal angle under `SMOOTH_ANGLE_DEG`. */
function smoothGroup(triangles: readonly Triangle[], seed: number): Set<number> {
  const keyOf = (p: Vec3, q: Vec3): string => {
    const [kp, kq] = [quantizedKey(p, VERTEX_UNIT), quantizedKey(q, VERTEX_UNIT)];
    return kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
  };
  const owners = new Map<string, number[]>();
  triangles.forEach((triangle, index) => {
    for (let i = 0; i < 3; i += 1) {
      const key = keyOf(triangle[i] as Vec3, triangle[(i + 1) % 3] as Vec3);
      owners.set(key, [...(owners.get(key) ?? []), index]);
    }
  });
  const limit = Math.cos((SMOOTH_ANGLE_DEG * Math.PI) / 180);
  const group = new Set<number>([seed]);
  const queue = [seed];
  while (queue.length > 0) {
    const current = triangles[queue.shift() as number] as Triangle;
    for (let i = 0; i < 3; i += 1)
      for (const other of owners.get(keyOf(current[i] as Vec3, current[(i + 1) % 3] as Vec3)) ?? [])
        if (!group.has(other) && dot3(normalOf(current), normalOf(triangles[other] as Triangle)) > limit) {
          group.add(other);
          queue.push(other);
        }
  }
  return group;
}

interface Nearest {
  readonly distance: number;
  readonly triangle: Triangle | null;
}

/** Uniform grid over the group facets (each inserted in every cell its box grown by `reach` overlaps): nearest facet within `reach`. */
function groupIndex(group: readonly Triangle[], reach: number): (p: Vec3) => Nearest {
  const axis = (triangle: Triangle, k: number): number[] => triangle.map((v) => v[k] as number);
  const extents = group.map((t) => maxOf([0, 1, 2].map((k) => maxOf(axis(t, k)) - minOf(axis(t, k))))).sort((x, y) => x - y);
  const cell = Math.max(2 * reach, extents[extents.length >> 1] ?? 0, 1e-12);
  const at = (value: number): number => Math.floor(value / cell);
  const cells = new Map<string, Triangle[]>();
  for (const triangle of group) {
    const [lx, ly, lz] = [0, 1, 2].map((k) => [at(minOf(axis(triangle, k)) - reach), at(maxOf(axis(triangle, k)) + reach)] as const);
    for (let i = (lx as readonly [number, number])[0]; i <= (lx as readonly [number, number])[1]; i += 1)
      for (let j = (ly as readonly [number, number])[0]; j <= (ly as readonly [number, number])[1]; j += 1)
        for (let k = (lz as readonly [number, number])[0]; k <= (lz as readonly [number, number])[1]; k += 1) {
          const key = `${i},${j},${k}`;
          cells.set(key, [...(cells.get(key) ?? []), triangle]);
        }
  }
  return (p) => {
    let best: Nearest = { distance: Infinity, triangle: null };
    for (const triangle of cells.get(`${at(p[0])},${at(p[1])},${at(p[2])}`) ?? []) {
      const distance = distance3(p, closestPointOnTriangle(p, triangle));
      if (distance < best.distance) best = { distance, triangle };
    }
    return best.distance <= reach ? best : { distance: Infinity, triangle: null };
  };
}

/**
 * Elements that own a boundary face on the curved face nearest to the point, or an explanation.
 * @failure too far / equally near two faces / the face is the whole surface / a mesh face between CHORD_EDGES and 2 x CHORD_EDGES of it / no mesh face on it -> string
 */
export function curvedFaceElements(input: CurvedFaceInput): number[] | string {
  const { triangles, distances, seed, point, scale, edge, boundary, position } = input;
  const least = distances[seed] as number;
  const reach = FACE_REACH_EDGES * edge;
  if (least > reach) return `the nearest face is ${least} from [${point.join(', ')}] (limit ${reach})`;
  const group = smoothGroup(triangles, seed);
  if (group.size === triangles.length)
    return `facesNear [${point.join(', ')}] is on a face that is the whole surface of the part (a sphere or torus): use an entity or box region`;
  if (distances.some((distance, index) => !group.has(index) && distance - least <= TIE * scale))
    return `facesNear [${point.join(', ')}] is equally near two faces: move it closer to one`;
  const limit = CHORD_EDGES * edge;
  const nearest = groupIndex(
    [...group].map((index) => triangles[index] as Triangle),
    2 * limit,
  );
  const agree = Math.cos((SMOOTH_ANGLE_DEG * Math.PI) / 180);
  const known = new Map<number, number>();
  const gap = (node: number): number => {
    const cached = known.get(node);
    if (cached !== undefined) return cached;
    const value = nearest(position(node)).distance;
    known.set(node, value);
    return value;
  };
  const found = new Set<number>();
  let marginal = false;
  for (const face of boundary) {
    const corners = face.corners.map(position) as [Vec3, Vec3, Vec3];
    const worst = maxOf(face.corners.map(gap));
    if (worst > 2 * limit) continue;
    const facet = nearest(centroidOf(corners)).triangle;
    if (facet === null || Math.abs(dot3(normalOf(corners), normalOf(facet))) < agree) continue;
    if (worst > limit) marginal = true;
    else found.add(face.element);
  }
  if (marginal)
    return `facesNear [${point.join(', ')}]: a mesh face lies ${limit} to ${2 * limit} from the display facets of the face (the display tessellation is too coarse for this mesh)`;
  return found.size === 0 ? `no mesh face of the part lies on the curved face nearest to [${point.join(', ')}]` : [...found];
}
