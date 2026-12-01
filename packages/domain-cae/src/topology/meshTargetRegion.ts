/**
 * A `target` keep-in / keep-out region of a mesh study as an element mask (UNSTRUCTURED_SPEC §14, §17): the elements with a face on the planar or curved face
 * a `facesNear` point selects (or a mesh edge on the straight or curved feature edge an `edgesNear` point selects, or a corner at the node a `pointsNear` point selects), plus `depthLayers` layers of elements that share a corner node
 * with the set so far. Only elements of the target's entity count.
 */

// @invariant display-mesh: the target face is read from the stored triangles of the solid (a curved face goes through `curvedFaceElements`, UNSTRUCTURED_SPEC §17)
// @invariant face-set: a mesh face belongs to the target when it is a boundary face of the entity's elements (owned by one) with all three corners on the planar face nearest to the point (a flat face beside a fillet is planar), or on the curved face (`curvedFaceElements`)
// @invariant layers: a layer adds every element of the entity that shares a corner node with the elements of the layer before
import type { FeaTarget } from '@core/model/feaTarget';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { closestPointOnTriangle, type Triangle } from '@core/geometry/triangleQueries';
import { is3D, type CadDocument, type Vec3 } from '@core/model/types';
import { distance3, dot3, normalize3, cross3, sub3 } from '@lib/vec3';
import { EDGE_REACH_EDGES, elementsOnChain, featureSegments, nearestFeatureEdge, onFeatureEdge } from './meshEdgeRegion';
import { medianEdge, type MeshDomain } from './meshDomain';
import { planarGroup } from './mapping';
import { pointAt } from './meshMath';
import { continuesSmoothly, curvedFaceElements, faceKind, facetIndex, type FacetIndex } from './meshCurvedFace';

/** Relative distance (to the entity's extent) within which a mesh corner lies on a face. */
const ON_FACE = 1e-6;
/** Corners of each face of a tetrahedron (corner indices). */
const TET_FACES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 1, 3],
  [0, 2, 3],
  [1, 2, 3],
];

interface EntityMesh {
  readonly elements: readonly number[];
  readonly corners: (element: number) => readonly number[];
  readonly position: (node: number) => Vec3;
}

/** Distance of a `pointsNear` point from the nearest node, in median element edges. */
const POINT_REACH_EDGES = 3;

const normalOf = ([a, b, c]: Triangle): Vec3 => normalize3(cross3(sub3(b, a), sub3(c, a)));

const distanceToGroup = (point: Vec3, group: readonly Triangle[]): number =>
  group.reduce((least, triangle) => Math.min(least, distance3(point, closestPointOnTriangle(point, triangle))), Infinity);

interface BoundaryFace {
  readonly element: number;
  /** Corner nodes, ascending. */
  readonly corners: readonly number[];
}

/** Faces owned by exactly one element of the entity. */
function boundaryFaces(mesh: EntityMesh): BoundaryFace[] {
  const owners = new Map<string, { count: number; face: BoundaryFace }>();
  for (const element of mesh.elements) {
    const corners = mesh.corners(element);
    for (const face of TET_FACES) {
      const nodes = face.map((k) => corners[k] ?? 0).sort((x, y) => x - y);
      const key = nodes.join(',');
      const known = owners.get(key);
      owners.set(key, { count: known === undefined ? 1 : known.count + 1, face: { element, corners: nodes } });
    }
  }
  return [...owners.values()].filter((entry) => entry.count === 1).map((entry) => entry.face);
}

/** Elements that own a boundary face lying on the planar face nearest to `point`, or an explanation. */
function faceElements(
  mesh: EntityMesh,
  boundary: readonly BoundaryFace[],
  surface: FacetIndex,
  point: Vec3,
  scale: number,
  edge: number,
): number[] | string {
  const { triangles } = surface;
  const distances = triangles.map((triangle, index) =>
    surface.normals[index] === null ? Infinity : distance3(point, closestPointOnTriangle(point, triangle)),
  );
  const nearest = distances.reduce((least, value) => Math.min(least, value), Infinity);
  const seed = distances.indexOf(nearest);
  if (seed < 0 || nearest === Infinity) return 'the entity has no surface triangle';
  const groupIndices = planarGroup(triangles, seed);
  const kind = continuesSmoothly(surface, groupIndices) ? faceKind(surface, seed) : 'flat';
  if (kind === 'tangent')
    return `facesNear [${point.join(', ')}] is on a flat face tangent to curved faces that are not smaller than it (a fillet, a small flat between fillets): use an entity or box region`;
  if (kind === 'strip') return curvedFaceElements({ surface, distances, seed, point, scale, edge, boundary, position: mesh.position });
  const group = groupIndices.map((index) => triangles[index] as Triangle);
  const [a] = triangles[seed] as Triangle;
  const normal = normalOf(triangles[seed] as Triangle);
  const tolerance = ON_FACE * scale;
  const onFace = (node: number): boolean => {
    const p = mesh.position(node);
    return Math.abs(dot3(sub3(p, a), normal)) <= tolerance && distanceToGroup(p, group) <= tolerance;
  };
  const found = boundary.filter((face) => face.corners.every(onFace)).map((face) => face.element);
  return found.length === 0 ? `no mesh face of the part lies on the face nearest to [${point.join(', ')}]` : found;
}

/** Elements with the corner node nearest to `point`, or an explanation. */
function pointElements(mesh: EntityMesh, point: Vec3, reach: number): number[] | string {
  let best = { node: -1, distance: Infinity };
  for (const element of mesh.elements)
    for (const node of mesh.corners(element)) {
      const distance = distance3(point, mesh.position(node));
      if (distance < best.distance) best = { node, distance };
    }
  if (best.node < 0 || best.distance > reach) return `point [${point.join(', ')}] is ${best.distance} from the nearest node of the part`;
  return mesh.elements.filter((element) => mesh.corners(element).includes(best.node));
}

/** The elements of `mesh` that share a corner node with `current`, `current` included. */
function grown(mesh: EntityMesh, current: ReadonlySet<number>): Set<number> {
  const nodes = new Set<number>();
  for (const element of current) for (const node of mesh.corners(element)) nodes.add(node);
  const next = new Set(current);
  for (const element of mesh.elements) if (mesh.corners(element).some((node) => nodes.has(node))) next.add(element);
  return next;
}

/**
 * Element mask (design-domain elements only) of a target region.
 * @param depthLayers element layers added around the face / point elements (0: only the elements with a face on the target)
 * @failure unknown / non-solid / unmeshed entity, an ambiguous / too far / too coarsely displayed edge or face, a selector that maps to no element -> `{ error }`
 */
export function targetMask(
  doc: CadDocument,
  domain: MeshDomain,
  lengthFactor: number,
  target: FeaTarget,
  depthLayers: number,
): Uint8Array | { readonly error: string } {
  const entity = Object.hasOwn(doc.entities, target.entityId) ? doc.entities[target.entityId] : undefined;
  if (entity === undefined || !is3D(entity)) return { error: `'${target.entityId}' is not an existing 3D solid` };
  const elements = domain.entityOf.flatMap((id, element) => (id === target.entityId ? [element] : []));
  if (elements.length === 0) return { error: `'${target.entityId}' has no element in the mesh` };
  const per = domain.nodesPerElement;
  const mesh: EntityMesh = {
    elements,
    corners: (element) => Array.from({ length: 4 }, (_, k) => domain.elements[per * element + k] ?? 0),
    position: (node) => {
      const [x, y, z] = pointAt(domain.nodes, node);
      return [x / lengthFactor, y / lengthFactor, z / lengthFactor];
    },
  };
  const coordinates = elements.flatMap((element) => mesh.corners(element).flatMap((node) => mesh.position(node)));
  const extent = coordinates.reduce((box, value) => ({ low: Math.min(box.low, value), high: Math.max(box.high, value) }), {
    low: Infinity,
    high: -Infinity,
  });
  const scale = Math.max(1e-12, extent.high - extent.low);
  const triangles = entityToTriangles(entity, doc);
  const medianLength = medianEdge(domain) / lengthFactor;
  let selected = new Set<number>();
  const hasFaces = (target.facesNear ?? []).length > 0;
  const boundary = hasFaces ? boundaryFaces(mesh) : [];
  const surface = facetIndex(hasFaces ? triangles : [], scale);
  for (const point of target.facesNear ?? []) {
    const found = faceElements(mesh, boundary, surface, point, scale, medianLength);
    if (typeof found === 'string') return { error: found };
    found.forEach((element) => selected.add(element));
  }
  const segments = (target.edgesNear ?? []).length > 0 ? featureSegments(triangles, scale) : [];
  const edgeLimits = {
    reach: EDGE_REACH_EDGES * medianLength,
    tolerance: Math.max(ON_FACE * scale, (1e-3 * medianEdge(domain)) / lengthFactor),
    scale,
  };
  for (const point of target.edgesNear ?? []) {
    const edge = nearestFeatureEdge(segments, point, edgeLimits);
    if (typeof edge === 'string') return { error: edge };
    let found: readonly number[];
    if ('measure' in edge) {
      const onChain = elementsOnChain(edge, elements, mesh.corners, mesh.position);
      if (onChain.ambiguous)
        return {
          error: `edgesNear [${point.join(', ')}]: mesh nodes lie within two chord errors of the curved edge but not along it (the display tessellation is too coarse for this mesh): use an entity or box region`,
        };
      found = onChain.found;
    } else {
      const known = new Map<number, boolean>();
      const onEdge = (node: number): boolean => {
        const cached = known.get(node);
        if (cached !== undefined) return cached;
        const value = onFeatureEdge(edge, mesh.position(node));
        known.set(node, value);
        return value;
      };
      found = elements.filter((element) => mesh.corners(element).filter(onEdge).length >= 2);
    }
    found.forEach((element) => selected.add(element));
    if (found.length === 0) return { error: `no mesh edge of the part lies on the feature edge nearest to [${point.join(', ')}]` };
  }
  for (const point of target.pointsNear ?? []) {
    const found = pointElements(mesh, point, POINT_REACH_EDGES * medianLength);
    if (typeof found === 'string') return { error: found };
    found.forEach((element) => selected.add(element));
  }
  for (let layer = 0; layer < depthLayers; layer += 1) selected = grown(mesh, selected);
  const mask = new Uint8Array(domain.count);
  for (const element of selected) if (domain.inDesign[element] === 1) mask[element] = 1;
  return mask;
}
