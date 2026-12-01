/**
 * Elements along a CURVED face of a part (UNSTRUCTURED_SPEC §17): the smooth facet group nearest to a `facesNear` point, matched to the mesh by
 * distance (the display tessellation's chord error is not stored, so it is bounded through the median element edge).
 */

// @invariant smooth-group: grown from the facet nearest to the point across facet edges whose neighbouring normals differ by less than SMOOTH_ANGLE_DEG; a fillet / chamfer edge stops it
// @invariant flat-face: a coplanar group much larger than its smooth neighbours (a flat face beside a fillet) is a flat face: it is not grown past; a curved group that reaches one is refused
// @invariant chord-bound: a boundary mesh face belongs to the group when its three corners lie within CHORD_EDGES median element edges of the group and its normal agrees with the nearest facet; a face between CHORD_EDGES and 2 x CHORD_EDGES is ambiguous and refused
// @invariant refusals: a point farther than FACE_REACH_EDGES median edges, a point equally near two faces, a group that is the whole surface of the part
import type { Triangle } from '@core/geometry/triangleQueries';
import { closestPointOnTriangle } from '@core/geometry/triangleQueries';
import type { Vec3 } from '@core/model/types';
import { cross3, distance3, dot3, normalize3, sub3 } from '@lib/vec3';
import { quantizedKey } from '@lib/quantize';
import { maxOf } from '@lib/arrayExtrema';
import { boxGrid, boxOfPoints } from './meshGrid';

/** Dihedral angle (degrees) below which a neighbouring facet continues the curved face. */
const SMOOTH_ANGLE_DEG = 35;
const SMOOTH_COSINE = Math.cos((SMOOTH_ANGLE_DEG * Math.PI) / 180);
/** Largest distance of the point from the face, in median element edges. */
const FACE_REACH_EDGES = 3;
/** Distance of a mesh corner from the display facets (the chord error bound), in median element edges. */
const CHORD_EDGES = 0.25;
/** Relative (to the part extent) distance difference below which two faces are equally near. */
const TIE = 1e-3;
/** A coplanar group whose diagonal exceeds this many times the diagonal of its largest smooth neighbour facet is a flat face. */
const FLAT_RATIO = 2;
const VERTEX_UNIT = 1e-6;

/** Facets of a part surface with their unit normals (null: zero area, skipped) and the facets sharing an edge with each. */
export interface SurfaceIndex {
  readonly triangles: readonly Triangle[];
  readonly normals: readonly (Vec3 | null)[];
  readonly adjacent: readonly (readonly number[])[];
  /** Memo of the coplanar class of each facet. */
  readonly classes: Map<number, readonly number[]>;
  readonly diagonals: Map<readonly number[], number>;
}

const normalOf = ([a, b, c]: Triangle): Vec3 => normalize3(cross3(sub3(b, a), sub3(c, a)));

/** Builds the facet adjacency and normals once per target (zero-area facets, like the sphere poles, are left out). */
export function surfaceIndex(triangles: readonly Triangle[], scale: number): SurfaceIndex {
  const degenerate = 1e-12 * scale * scale;
  const normals = triangles.map(([a, b, c]) => {
    const area = cross3(sub3(b, a), sub3(c, a));
    return Math.sqrt(dot3(area, area)) < degenerate ? null : normalize3(area);
  });
  const owners = new Map<string, number[]>();
  triangles.forEach((triangle, index) => {
    if (normals[index] === null) return;
    for (let i = 0; i < 3; i += 1) {
      const [kp, kq] = [quantizedKey(triangle[i] as Vec3, VERTEX_UNIT), quantizedKey(triangle[(i + 1) % 3] as Vec3, VERTEX_UNIT)];
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      const known = owners.get(key);
      if (known === undefined) owners.set(key, [index]);
      else known.push(index);
    }
  });
  const adjacent: number[][] = triangles.map(() => []);
  for (const sharing of owners.values())
    for (const a of sharing)
      for (const b of sharing) if (a !== b && !(adjacent[a] as number[]).includes(b)) (adjacent[a] as number[]).push(b);
  return { triangles, normals, adjacent, classes: new Map(), diagonals: new Map() };
}

const cosineOf = (surface: SurfaceIndex, a: number, b: number): number => dot3(surface.normals[a] as Vec3, surface.normals[b] as Vec3);
const smoothNeighbours = (surface: SurfaceIndex, index: number): number[] =>
  (surface.adjacent[index] ?? []).filter((other) => cosineOf(surface, index, other) > SMOOTH_COSINE);

/** Whether a facet outside `group` shares an edge with it at a dihedral angle below `SMOOTH_ANGLE_DEG`: the group is a piece of a curved face. */
export function continuesSmoothly(surface: SurfaceIndex, group: readonly number[]): boolean {
  const inGroup = new Set(group);
  return group.some((index) => surface.normals[index] !== null && smoothNeighbours(surface, index).some((other) => !inGroup.has(other)));
}

const diagonalOf = (points: readonly Vec3[]): number => {
  const [low, high] = boxOfPoints(points);
  return distance3(low, high);
};

/** Coplanar class of `start` (adjacent facets whose normals agree to 1e-9), memoised per facet. */
function classOf(surface: SurfaceIndex, start: number): readonly number[] {
  const known = surface.classes.get(start);
  if (known !== undefined) return known;
  const members = [start];
  const seen = new Set(members);
  for (let head = 0; head < members.length; head += 1)
    for (const other of surface.adjacent[members[head] as number] ?? [])
      if (!seen.has(other) && cosineOf(surface, start, other) > 1 - 1e-9) {
        seen.add(other);
        members.push(other);
      }
  for (const member of members) surface.classes.set(member, members);
  return members;
}

function classDiagonal(surface: SurfaceIndex, index: number): number {
  const members = classOf(surface, index);
  const known = surface.diagonals.get(members);
  if (known !== undefined) return known;
  const value = diagonalOf(members.flatMap((member) => [...(surface.triangles[member] as Triangle)]));
  surface.diagonals.set(members, value);
  return value;
}

/** Whether the coplanar class of `index` is a flat face (much larger than every smooth neighbouring class) rather than one chord strip of a curved face. */
export function isFlat(surface: SurfaceIndex, index: number): boolean {
  const members = classOf(surface, index);
  const own = classDiagonal(surface, index);
  let neighbour = 0;
  for (const member of members)
    if (surface.normals[member] !== null)
      for (const other of smoothNeighbours(surface, member))
        if (classOf(surface, other) !== members) neighbour = Math.max(neighbour, classDiagonal(surface, other));
  return neighbour > 0 && own > FLAT_RATIO * neighbour;
}

/** Facets connected to `seed` through shared edges at a neighbouring-normal angle under `SMOOTH_ANGLE_DEG`. */
function smoothGroup(surface: SurfaceIndex, seed: number): Set<number> {
  const group = new Set<number>([seed]);
  const queue = [seed];
  for (let head = 0; head < queue.length; head += 1)
    for (const other of smoothNeighbours(surface, queue[head] as number))
      if (!group.has(other)) {
        group.add(other);
        queue.push(other);
      }
  return group;
}

interface Nearest {
  readonly distance: number;
  readonly triangle: Triangle | null;
}

/** Grid of cells sized from `reach` over the group facets: the nearest facet within `reach`. */
function groupIndex(group: readonly Triangle[], reach: number): (p: Vec3) => Nearest {
  const candidates = boxGrid(group, (triangle) => boxOfPoints(triangle), reach, 2 * reach);
  return (p) => {
    let best: Nearest = { distance: Infinity, triangle: null };
    for (const triangle of candidates(p)) {
      const distance = distance3(p, closestPointOnTriangle(p, triangle));
      if (distance < best.distance) best = { distance, triangle };
    }
    return best.distance <= reach ? best : { distance: Infinity, triangle: null };
  };
}

interface CurvedFaceInput {
  readonly surface: SurfaceIndex;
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

/**
 * Elements that own a boundary face on the curved face nearest to the point, or an explanation.
 * @failure too far / equally near two faces / the face is the whole surface / it runs into a flat face / a mesh face between CHORD_EDGES and 2 x CHORD_EDGES of it / no mesh face on it -> string
 */
export function curvedFaceElements(input: CurvedFaceInput): number[] | string {
  const { surface, distances, seed, point, scale, edge, boundary, position } = input;
  const { triangles } = surface;
  const least = distances[seed] as number;
  const reach = FACE_REACH_EDGES * edge;
  if (least > reach) return `the nearest face is ${least} from [${point.join(', ')}] (limit ${reach})`;
  const group = smoothGroup(surface, seed);
  if (group.size === surface.normals.filter((normal) => normal !== null).length)
    return `facesNear [${point.join(', ')}] is on a face that is the whole surface of the part (a sphere or torus): use an entity or box region`;
  if (distances.some((distance, index) => !group.has(index) && distance - least <= TIE * scale))
    return `facesNear [${point.join(', ')}] is equally near two faces: move it closer to one`;
  if ([...new Set([...group].map((index) => classOf(surface, index)))].some((members) => isFlat(surface, members[0] as number)))
    return `facesNear [${point.join(', ')}] is on a curved face that runs tangentially into a flat face: use an entity or box region`;
  const limit = CHORD_EDGES * edge;
  const nearest = groupIndex(
    [...group].map((index) => triangles[index] as Triangle),
    2 * limit,
  );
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
    if (facet === null || Math.abs(dot3(normalOf(corners), normalOf(facet))) < SMOOTH_COSINE) continue;
    if (worst > limit) marginal = true;
    else found.add(face.element);
  }
  if (marginal)
    return `facesNear [${point.join(', ')}]: a mesh face lies ${limit} to ${2 * limit} from the display facets of the face (the display tessellation is too coarse for this mesh): use an entity or box region`;
  return found.size === 0 ? `no mesh face of the part lies on the curved face nearest to [${point.join(', ')}]` : [...found];
}
