/** Stress peaks at sharp inner corners (audit U-03): linear elasticity gives no finite stress there, so the reported peak grows with every finer mesh. */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { cross3, dot3, len3, sub3 } from '@lib/vec3';
import { memoByObject } from '@lib/memoByObject';
import { nodeCoordinates } from './fields';
import { meshSkin, type SkinTriangle } from './fieldSurface';

/** Smallest turn (degrees) between two skin facets that counts as a corner: a fillet meshed with at least three facets per right angle stays below it. */
const SHARP_TURN_DEG = 40;
const SHARP_COSINE = Math.cos((SHARP_TURN_DEG * Math.PI) / 180);

const skinOf = memoByObject((mesh: FeMeshArtifact): readonly SkinTriangle[] => meshSkin(mesh, nodeCoordinates(mesh)));

/** The nodes of every element that uses `node`. */
function neighbourhood(mesh: FeMeshArtifact, node: number): Set<number> {
  const near = new Set<number>([node]);
  for (const block of mesh.blocks)
    for (const element of block.elements) {
      const at = element.indexOf(node, 1);
      if (at > 0) for (const other of element.slice(1)) near.add(other);
    }
  return near;
}

interface Facet {
  readonly normal: Vec3;
  readonly nodes: SkinTriangle;
}

/** True when the facets fold inwards over edge `a`-`b` by more than the sharp turn. */
function foldsInwards(first: Facet, second: Facet, a: number, b: number, coordinates: ReadonlyMap<number, Vec3>): boolean {
  if (dot3(first.normal, second.normal) > SHARP_COSINE) return false;
  const onEdge = coordinates.get(a);
  const apexId = second.nodes.find((node) => node !== a && node !== b);
  const apex = apexId === undefined ? undefined : coordinates.get(apexId);
  return onEdge !== undefined && apex !== undefined && dot3(first.normal, sub3(apex, onEdge)) > 0;
}

/**
 * True when `node` lies on, or shares an element with, an edge where the surface of the solid mesh turns inwards by more than 40 degrees.
 * @invariant only tetrahedral blocks have a skin: false on shell, plane and beam meshes
 */
export function atSharpInnerCorner(mesh: FeMeshArtifact, node: number): boolean {
  const near = neighbourhood(mesh, node);
  const coordinates = nodeCoordinates(mesh);
  const edges = new Map<string, { facet: Facet; a: number; b: number }[]>();
  for (const nodes of skinOf(mesh)) {
    if (!nodes.some((id) => near.has(id))) continue;
    const [p, q, r] = nodes.map((id) => coordinates.get(id));
    if (p === undefined || q === undefined || r === undefined) continue;
    const raw = cross3(sub3(q, p), sub3(r, p));
    const length = len3(raw);
    if (length === 0) continue;
    const facet: Facet = { nodes, normal: [raw[0] / length, raw[1] / length, raw[2] / length] };
    const sides = [
      [nodes[0], nodes[1]],
      [nodes[1], nodes[2]],
      [nodes[2], nodes[0]],
    ] as const;
    for (const [a, b] of sides) {
      if (!near.has(a) && !near.has(b)) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      edges.set(key, [...(edges.get(key) ?? []), { facet, a, b }]);
    }
  }
  return [...edges.values()].some(([first, second]) =>
    first === undefined || second === undefined ? false : foldsInwards(first.facet, second.facet, first.a, first.b, coordinates),
  );
}
