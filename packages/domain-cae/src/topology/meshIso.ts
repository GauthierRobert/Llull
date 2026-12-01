/**
 * Iso-surface of a recorded mesh density (UNSTRUCTURED_SPEC D10): the boundary of the solid `{ nodal density >= threshold }` inside the design domain,
 * by marching tetrahedra on the corner nodes (mid-side nodes of a C3D10 are ignored). The surface is the iso-triangles of the cut tetrahedra plus the
 * clipped faces of the design domain (faces owned by one design element), so it is closed; vertices are welded by node / edge key and numbered in
 * the order they first appear (tetrahedron index, then face / edge index), so the mesh depends on the mesh and the field only.
 */

import type { MeshData, Vec3 } from '@core/model/types';
import { cross3, dot3, sub3 } from '@lib/vec3';
import type { MeshDomain } from './meshDomain';
import { get, pointAt } from './meshMath';

/** A nodal value this close to the threshold is moved just below it: no vertex lands on a node, so no zero-area triangle. */
const SNAP = 1e-6;
/** Corner triples of the faces opposite each corner of a tetrahedron. */
const FACES: readonly (readonly [number, number, number])[] = [
  [1, 2, 3],
  [0, 2, 3],
  [0, 1, 3],
  [0, 1, 2],
];

/** Volume-weighted mean density of the design elements around each corner node (NaN where no design element touches the node). */
export function nodalDensity(domain: MeshDomain, field: Float32Array): Float64Array {
  const sum = new Float64Array(domain.nodes.length / 3);
  const weight = new Float64Array(sum.length);
  const per = domain.nodesPerElement;
  for (let element = 0; element < domain.count; element += 1) {
    if (domain.inDesign[element] !== 1) continue;
    const v = get(domain.volumes, element);
    if (!(v > 0)) continue;
    for (let k = 0; k < 4; k += 1) {
      const node = get(domain.elements, per * element + k);
      sum[node] = get(sum, node) + v * get(field, element);
      weight[node] = get(weight, node) + v;
    }
  }
  return sum.map((value, node) => (get(weight, node) > 0 ? value / get(weight, node) : Number.NaN));
}

interface Builder {
  readonly positions: number[];
  readonly indices: number[];
  readonly byKey: Map<string, number>;
}

/** A polygon vertex: a node of the mesh, or the crossing of the edge between two nodes (lower index first). */
type Vertex = { readonly node: number } | { readonly low: number; readonly high: number };

const keyOf = (vertex: Vertex): string => ('node' in vertex ? `n${vertex.node}` : `e${vertex.low},${vertex.high}`);

const crossing = (u: number, v: number): Vertex => (u < v ? { low: u, high: v } : { low: v, high: u });

const meanOf = (nodes: Float64Array, ids: readonly number[]): Vec3 => {
  const points = ids.map((id) => pointAt(nodes, id));
  const at = (k: 0 | 1 | 2): number => points.reduce((total, p) => total + p[k], 0) / points.length;
  return [at(0), at(1), at(2)];
};

/** The polygon (vertex list) of face (a, b, c) of a tetrahedron, wound out of it, clipped to the solid corners. */
function clippedFace(ring: readonly [number, number, number], inside: (node: number) => boolean): Vertex[] {
  const polygon: Vertex[] = [];
  ring.forEach((u, i) => {
    const v = get(ring, (i + 1) % 3);
    if (inside(u)) polygon.push({ node: u });
    if (inside(u) !== inside(v)) polygon.push(crossing(u, v));
  });
  return polygon;
}

/** The iso polygon of a cut tetrahedron: the crossing vertices of its edges, in a loop. `ins` / `outs` are its solid / void corners. */
function capPolygon(ins: readonly number[], outs: readonly number[]): Vertex[] {
  if (ins.length === 2)
    return [
      crossing(get(ins, 0), get(outs, 0)),
      crossing(get(ins, 0), get(outs, 1)),
      crossing(get(ins, 1), get(outs, 1)),
      crossing(get(ins, 1), get(outs, 0)),
    ];
  return ins.length === 1 ? outs.map((o) => crossing(get(ins, 0), o)) : ins.map((i) => crossing(i, get(outs, 0)));
}

/**
 * Closed, welded iso-surface of `field` at `threshold` inside the design domain (positions in document units: mesh length / `lengthFactor`), the
 * normals pointing out of the solid.
 * @invariant vertex and triangle order depend on the mesh and the field only
 */
export function marchingMeshIso(domain: MeshDomain, field: Float32Array, threshold: number, lengthFactor: number): MeshData {
  const density = nodalDensity(domain, field);
  const value = (node: number): number => {
    const v = get(density, node);
    return Math.abs(v - threshold) < SNAP ? threshold - SNAP : v;
  };
  const solid = (node: number): boolean => value(node) > threshold;
  const per = domain.nodesPerElement;
  const design = Array.from({ length: domain.count }, (_, e) => e).filter((e) => domain.inDesign[e] === 1);
  const corners = (element: number): [number, number, number, number] =>
    [0, 1, 2, 3].map((k) => get(domain.elements, per * element + k)) as [number, number, number, number];
  const faceKey = (a: number, b: number, c: number): string => [a, b, c].sort((x, y) => x - y).join(',');
  const faceCount = new Map<string, number>();
  for (const element of design) {
    const q = corners(element);
    for (const [i, j, k] of FACES) {
      const key = faceKey(get(q, i), get(q, j), get(q, k));
      faceCount.set(key, (faceCount.get(key) ?? 0) + 1);
    }
  }
  const out: Builder = { positions: [], indices: [], byKey: new Map() };
  const vertexIndex = (vertex: Vertex): number => {
    const key = keyOf(vertex);
    const known = out.byKey.get(key);
    if (known !== undefined) return known;
    const index = out.positions.length / 3;
    if ('node' in vertex) for (const x of pointAt(domain.nodes, vertex.node)) out.positions.push(x / lengthFactor);
    else {
      const s = (threshold - value(vertex.low)) / (value(vertex.high) - value(vertex.low));
      const [p, q] = [pointAt(domain.nodes, vertex.low), pointAt(domain.nodes, vertex.high)];
      for (let k = 0; k < 3; k += 1) out.positions.push((p[k as 0 | 1 | 2] + s * (q[k as 0 | 1 | 2] - p[k as 0 | 1 | 2])) / lengthFactor);
    }
    out.byKey.set(key, index);
    return index;
  };
  const fan = (polygon: readonly Vertex[]): void => {
    const ids = polygon.map(vertexIndex);
    for (let i = 1; i + 1 < ids.length; i += 1) out.indices.push(get(ids, 0), get(ids, i), get(ids, i + 1));
  };
  for (const element of design) {
    const q = corners(element);
    const inside = q.map(solid);
    if (!inside.some(Boolean)) continue;
    for (const [oppositeIndex, face] of FACES.entries()) {
      const [a, b, c] = face.map((k) => get(q, k)) as [number, number, number];
      if (faceCount.get(faceKey(a, b, c)) !== 1) continue;
      const normal = cross3(
        sub3(pointAt(domain.nodes, b), pointAt(domain.nodes, a)),
        sub3(pointAt(domain.nodes, c), pointAt(domain.nodes, a)),
      );
      const away = sub3(meanOf(domain.nodes, [a, b, c]), pointAt(domain.nodes, get(q, oppositeIndex)));
      const polygon = clippedFace(dot3(normal, away) > 0 ? [a, b, c] : [a, c, b], solid);
      if (polygon.length >= 3) fan(polygon);
    }
    const ins = q.filter((_, k) => inside[k]);
    if (ins.length === 4) continue;
    const outs = q.filter((_, k) => !inside[k]);
    const cap = capPolygon(ins, outs);
    const [p0, p1, p2] = cap.slice(0, 3).map((vertex) => pointAt(out.positions, vertexIndex(vertex))) as [Vec3, Vec3, Vec3];
    const facing = cross3(sub3(p1, p0), sub3(p2, p0));
    fan(dot3(facing, sub3(meanOf(domain.nodes, outs), meanOf(domain.nodes, ins))) > 0 ? cap : [...cap].reverse());
  }
  return { positions: out.positions, indices: out.indices };
}
