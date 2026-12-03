/**
 * The geometry of one object for `measure_min_distance`: the clash bodies (oriented boxes) of a building element or a routed run, or the world triangles of a solid entity, as one mesh.
 * @invariant display-mesh: a solid entity is measured on its display tessellation (`entityToTriangles`), a curved surface to within that mesh tolerance; clash bodies are exact boxes
 */

import type { CadDocument, Entity } from '@core/model/types';
import type { MeshData, Vec3 } from '@core/model/types';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { getBuilding } from '../../../building/model';
import { type OrientedBox, elementBoxes } from '../../../industrial/clash/clashBoxes';
import { externalBodies } from '../../../industrial/clash/clashSources';
import { resolveObject } from '../../coordination/resolve';
import { getPlantData, own } from '../../../plant/data/model';

/** Most triangles one object may contribute (input guard: the distance query is a tree walk, not a free lunch). */
export const MAX_BODY_TRIANGLES = 2_000_000;

export interface DistanceBody {
  /** Canonical id (element, entity or run). */
  readonly id: string;
  readonly kind: 'element' | 'run' | 'entity';
  readonly label: string;
  readonly mesh: MeshData;
  /** Set for clash bodies: exact containment tests use them. */
  readonly boxes?: readonly OrientedBox[];
  /** A point of each part, for containment tests (a corner of each box, one vertex per connected shell of a mesh). */
  readonly samples: readonly Vec3[];
  /** False for a mesh with an open boundary (a sheet) or a degenerate one: it has no inside, so it cannot be the outer body of a containment test. Boxes are closed. */
  readonly closed: boolean;
}

export type BodyOutcome =
  | { readonly ok: true; readonly body: DistanceBody }
  | { readonly ok: false; readonly code: string; readonly message: string };

const SIGNS: ReadonlyArray<readonly [number, number, number]> = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];
/** Two triangles per face, counter-clockwise from outside (corner numbers of SIGNS). */
const BOX_TRIANGLES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1],
  [0, 3, 2],
  [4, 5, 6],
  [4, 6, 7],
  [0, 1, 5],
  [0, 5, 4],
  [1, 2, 6],
  [1, 6, 5],
  [2, 3, 7],
  [2, 7, 6],
  [3, 0, 4],
  [3, 4, 7],
];

/** The eight corners of an oriented box. */
export function boxCorners(box: OrientedBox): Vec3[] {
  const [u, v, w] = box.axes;
  return SIGNS.map(([sx, sy, sz]): Vec3 => {
    const [a, b, c] = [sx * box.half[0], sy * box.half[1], sz * box.half[2]];
    return [
      box.center[0] + u[0] * a + v[0] * b + w[0] * c,
      box.center[1] + u[1] * a + v[1] * b + w[1] * c,
      box.center[2] + u[2] * a + v[2] * b + w[2] * c,
    ];
  });
}

function boxesMesh(boxes: readonly OrientedBox[]): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const box of boxes) {
    const base = positions.length / 3;
    for (const corner of boxCorners(box)) positions.push(corner[0], corner[1], corner[2]);
    for (const [a, b, c] of BOX_TRIANGLES) indices.push(base + a, base + b, base + c);
  }
  return { positions, indices };
}

const weld = (positions: readonly number[], vertex: number): string =>
  `${(positions[vertex * 3] as number).toFixed(5)},${(positions[vertex * 3 + 1] as number).toFixed(5)},${(positions[vertex * 3 + 2] as number).toFixed(5)}`;

/** Whether every edge of the triangle soup is shared by exactly two triangles (welded by position), and one vertex of each connected shell. */
export function shellsOf(positions: readonly number[]): { readonly closed: boolean; readonly samples: Vec3[] } {
  const ids = new Map<string, number>();
  const parent: number[] = [];
  const first: Vec3[] = [];
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    for (let cur = x; parent[cur] !== root; ) {
      const next = parent[cur] as number;
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const idOf = (vertex: number): number => {
    const key = weld(positions, vertex);
    let id = ids.get(key);
    if (id === undefined) {
      id = parent.length;
      ids.set(key, id);
      parent.push(id);
      first.push([positions[vertex * 3] as number, positions[vertex * 3 + 1] as number, positions[vertex * 3 + 2] as number]);
    }
    return id;
  };
  const edges = new Map<string, number>();
  for (let t = 0; t + 2 < positions.length / 3; t += 3) {
    const corner = [idOf(t), idOf(t + 1), idOf(t + 2)] as const;
    for (let k = 0; k < 3; k++) {
      const [a, b] = [corner[k] as number, corner[(k + 1) % 3] as number];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
      parent[find(a)] = find(b);
    }
  }
  let closed = edges.size > 0;
  for (const count of edges.values()) if (count !== 2) closed = false;
  const seen = new Set<number>();
  const samples: Vec3[] = [];
  first.forEach((point, id) => {
    const root = find(id);
    if (!seen.has(root)) {
      seen.add(root);
      samples.push(point);
    }
  });
  return { closed, samples };
}

function entityBody(entity: Entity, doc: CadDocument, limit: number): BodyOutcome {
  const triangles = entityToTriangles(entity, doc);
  if (triangles.length === 0)
    return { ok: false, code: 'MIN_NO_GEOMETRY', message: `${entity.id} (${entity.kind}) has no solid surface to measure from` };
  if (triangles.length > limit)
    return { ok: false, code: 'MIN_TOO_LARGE', message: `${entity.id} has ${triangles.length} triangles (limit ${limit})` };
  const positions = triangles.flatMap((triangle) => triangle.flat());
  const shells = shellsOf(positions);
  return {
    ok: true,
    body: {
      id: entity.id,
      kind: 'entity',
      label: entity.id,
      mesh: { positions, indices: Array.from({ length: positions.length / 3 }, (_, k) => k) },
      samples: shells.samples,
      closed: shells.closed,
    },
  };
}

function boxBody(id: string, kind: 'element' | 'run', label: string, boxes: readonly OrientedBox[], limit: number): BodyOutcome {
  if (boxes.length === 0)
    return { ok: false, code: 'MIN_NO_GEOMETRY', message: `${label} has no clash body (its category is not checked for clashes)` };
  if (boxes.length * 12 > limit)
    return { ok: false, code: 'MIN_TOO_LARGE', message: `${label} has ${boxes.length} bodies (limit ${Math.floor(limit / 12)})` };
  return {
    ok: true,
    body: { id, kind, label, mesh: boxesMesh(boxes), boxes, samples: boxes.map((box) => boxCorners(box)[0] as Vec3), closed: true },
  };
}

/** The body `reference` names (entity id, building element id, plant tag or plant object id, run id), or why it has none. */
export function bodyOf(doc: CadDocument, reference: string, limit: number = MAX_BODY_TRIANGLES): BodyOutcome {
  const resolved = resolveObject(doc, reference);
  const id = resolved.ok ? resolved.id : reference;
  const building = getBuilding(doc);
  const element = own(building.elements, id);
  if (element !== undefined) return boxBody(id, 'element', `${id} (${element.mark})`, elementBoxes(doc, building, element), limit);
  const entity = own(doc.entities, id);
  if (entity !== undefined) return entityBody(entity, doc, limit);
  const group = externalBodies(doc).filter((body) => body.kind === 'solid' && body.accessoryOf === undefined && body.group === id);
  if (group.length > 0)
    return boxBody(
      id,
      'run',
      id,
      group.map((body) => body.box),
      limit,
    );
  if (!resolved.ok) return { ok: false, code: 'MIN_OBJECT_UNKNOWN', message: resolved.message };
  const plant = own(getPlantData(doc).objects, id);
  return {
    ok: false,
    code: 'MIN_NO_GEOMETRY',
    message: `${plant === undefined ? id : plant.tag} stands for no model object with a body (a reserved tag or an object without clash geometry)`,
  };
}
