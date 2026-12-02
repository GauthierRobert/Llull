/**
 * The 05 tetrahedral mesh as the unstructured optimiser reads it (UNSTRUCTURED_SPEC §5): every block of the mesh is one element list (C3D4 or
 * C3D10, one type), the blocks of the design domain are the design variables and the other blocks stay solid. Coordinates are those of the
 * mesh artifact (analysis length unit); element order = block order, then element order inside the block.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import { hypotOf } from '@lib/hypotOf';
import { cross3, dot3, sub3 } from '@lib/vec3';
import type { Vec3 } from '@core/model/vectors';
import { get, pointAt } from './meshMath';

export type MeshElementType = 'C3D4' | 'C3D10';

export interface MeshRefusal {
  readonly code: 'TOP_MESH_UNSUPPORTED' | 'TOP_DOMAIN_INVALID' | 'TOP_SETUP_INVALID';
  readonly message: string;
  readonly ids: readonly string[];
}

export const isMeshRefusal = (value: MeshDomain | MeshRefusal): value is MeshRefusal => 'code' in value;

export interface MeshDomain {
  readonly elementType: MeshElementType;
  readonly nodesPerElement: 4 | 10;
  readonly count: number;
  readonly designCount: number;
  /** 05 node id -> index into `nodes` (artifact order). */
  readonly nodeIndex: ReadonlyMap<number, number>;
  /** 05 element id -> element index. */
  readonly elementIndex: ReadonlyMap<number, number>;
  /** x y z per node. */
  readonly nodes: Float64Array;
  /** `nodesPerElement` node indices per element. */
  readonly elements: Uint32Array;
  /** Owning entity of each element. */
  readonly entityOf: readonly string[];
  /** 1 = the element belongs to the design domain, 0 = it stays solid. */
  readonly inDesign: Uint8Array;
  /** Volume of the corner tetrahedron of each element (analysis length unit cubed). */
  readonly volumes: Float64Array;
  /** Mean of the corner nodes, 3 per element. */
  readonly centroids: Float64Array;
}

const NODES_PER: Readonly<Record<MeshElementType, 4 | 10>> = { C3D4: 4, C3D10: 10 };
/** Corner pairs of a tetrahedron. */
const TET_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
];

const cache = new WeakMap<FeMeshArtifact, Map<string, MeshDomain | MeshRefusal>>();

const refuse = (code: MeshRefusal['code'], message: string, ids: readonly string[] = []): MeshRefusal => ({ code, message, ids });

/** Signed volume of the tetrahedron (a, b, c, d) read from `nodes`. */
function tetVolume(nodes: Float64Array, a: number, b: number, c: number, d: number): number {
  const [pa, pb, pc, pd] = [a, b, c, d].map((node) => pointAt(nodes, node)) as [Vec3, Vec3, Vec3, Vec3];
  return dot3(sub3(pb, pa), cross3(sub3(pc, pa), sub3(pd, pa))) / 6;
}

/** The element type shared by every block, or the refusal naming the first block that differs. */
function commonType(mesh: FeMeshArtifact): MeshElementType | MeshRefusal {
  const first = mesh.blocks[0]?.type;
  if (first === undefined) return refuse('TOP_DOMAIN_INVALID', 'the mesh has no element block');
  const bad = mesh.blocks.find((block) => block.type !== 'C3D4' && block.type !== 'C3D10');
  if (bad !== undefined)
    return refuse(
      'TOP_MESH_UNSUPPORTED',
      `block '${bad.entityId}' has ${bad.type} elements: a mesh study reads C3D4 / C3D10 tetrahedra only (re-mesh with set_mesh_controls elementFamily tet, or use a voxel study)`,
      [bad.entityId],
    );
  const mixed = mesh.blocks.find((block) => block.type !== first);
  if (mixed !== undefined)
    return refuse(
      'TOP_MESH_UNSUPPORTED',
      `the mesh mixes ${first} and ${mixed.type} blocks ('${mixed.entityId}'): a mesh study needs one element order (set_mesh_controls order)`,
      [mixed.entityId],
    );
  return first as MeshElementType;
}

function build(mesh: FeMeshArtifact, designDomain: readonly string[]): MeshDomain | MeshRefusal {
  const type = commonType(mesh);
  if (typeof type !== 'string') return type;
  const per = NODES_PER[type];
  const missing = designDomain.filter((id) => !mesh.blocks.some((block) => block.entityId === id));
  if (designDomain.length === 0 || missing.length > 0)
    return refuse(
      'TOP_DOMAIN_INVALID',
      `${missing.join(', ') || 'the design domain'} ${missing.length === 1 ? 'has' : 'have'} no element block in the mesh`,
      missing,
    );
  const nodeIndex = new Map<number, number>();
  const nodes = new Float64Array(3 * mesh.nodes.length);
  mesh.nodes.forEach((node, index) => {
    nodeIndex.set(node[0], index);
    nodes.set([node[1], node[2], node[3]], 3 * index);
  });
  const count = mesh.blocks.reduce((sum, block) => sum + block.elements.length, 0);
  const elements = new Uint32Array(per * count);
  const centroids = new Float64Array(3 * count);
  const volumes = new Float64Array(count);
  const inDesign = new Uint8Array(count);
  const entityOf: string[] = [];
  const elementIndex = new Map<number, number>();
  const design = new Set(designDomain);
  let at = 0;
  for (const block of mesh.blocks)
    for (const row of block.elements) {
      if (row.length !== per + 1)
        return refuse('TOP_SETUP_INVALID', `element ${row[0]} of '${block.entityId}' has ${row.length - 1} nodes, ${type} has ${per}`, [
          block.entityId,
        ]);
      for (let k = 0; k < per; k += 1) {
        const id = row[k + 1];
        const index = id === undefined ? undefined : nodeIndex.get(id);
        if (index === undefined)
          return refuse('TOP_SETUP_INVALID', `element ${row[0]} of '${block.entityId}' uses the unknown node ${id}`, [block.entityId]);
        elements[per * at + k] = index;
      }
      const [a, b, c, d] = [0, 1, 2, 3].map((k) => get(elements, per * at + k)) as [number, number, number, number];
      for (let k = 0; k < 3; k += 1) centroids[3 * at + k] = [a, b, c, d].reduce((sum, node) => sum + get(nodes, 3 * node + k), 0) / 4;
      volumes[at] = Math.abs(tetVolume(nodes, a, b, c, d));
      inDesign[at] = design.has(block.entityId) ? 1 : 0;
      if (row[0] !== undefined) elementIndex.set(row[0], at);
      entityOf.push(block.entityId);
      at += 1;
    }
  return {
    elementType: type,
    nodesPerElement: per,
    count,
    designCount: inDesign.reduce((sum, flag) => sum + flag, 0),
    nodeIndex,
    elementIndex,
    nodes,
    elements,
    entityOf,
    inDesign,
    volumes,
    centroids,
  };
}

/**
 * The element lists of `mesh` for a study with `designDomain` (memoised per mesh object).
 * @failure no block for a design-domain entity -> TOP_DOMAIN_INVALID; a block that is not C3D4 / C3D10, or two element orders -> TOP_MESH_UNSUPPORTED;
 *   a row with the wrong node count or an unknown node -> TOP_SETUP_INVALID
 */
export function meshDomainOf(mesh: FeMeshArtifact, designDomain: readonly string[]): MeshDomain | MeshRefusal {
  const key = [...designDomain].sort().join('\u0000');
  const known = cache.get(mesh) ?? new Map<string, MeshDomain | MeshRefusal>();
  cache.set(mesh, known);
  let domain = known.get(key);
  if (domain === undefined) {
    domain = build(mesh, designDomain);
    known.set(key, domain);
  }
  return domain;
}

/** Median length of the corner edges of the design-domain elements (analysis length unit), 0 without any. */
export function medianEdge(domain: MeshDomain): number {
  const lengths: number[] = [];
  for (let element = 0; element < domain.count; element += 1) {
    if (domain.inDesign[element] !== 1) continue;
    for (const [i, j] of TET_EDGES) {
      const a = get(domain.elements, domain.nodesPerElement * element + i);
      const b = get(domain.elements, domain.nodesPerElement * element + j);
      lengths.push(hypotOf([0, 1, 2].map((k) => get(domain.nodes, 3 * a + k) - get(domain.nodes, 3 * b + k))));
    }
  }
  lengths.sort((x, y) => x - y);
  const middle = lengths.length >> 1;
  return lengths.length === 0 ? 0 : lengths.length % 2 === 1 ? get(lengths, middle) : (get(lengths, middle - 1) + get(lengths, middle)) / 2;
}
