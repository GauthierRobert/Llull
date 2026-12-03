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
  /** A point of each part, for containment tests (a corner of each box, the first vertex of a mesh). */
  readonly samples: readonly Vec3[];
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
  return SIGNS.map(([sx, sy, sz]): Vec3 => {
    const along = [sx * box.half[0], sy * box.half[1], sz * box.half[2]] as const;
    return [0, 1, 2].map(
      (axis) => box.center[axis]! + box.axes[0][axis]! * along[0] + box.axes[1][axis]! * along[1] + box.axes[2][axis]! * along[2],
    ) as unknown as Vec3;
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

function entityBody(entity: Entity, doc: CadDocument, limit: number): BodyOutcome {
  const triangles = entityToTriangles(entity, doc);
  if (triangles.length === 0)
    return { ok: false, code: 'MIN_NO_GEOMETRY', message: `${entity.id} (${entity.kind}) has no solid surface to measure from` };
  if (triangles.length > limit)
    return { ok: false, code: 'MIN_TOO_LARGE', message: `${entity.id} has ${triangles.length} triangles (limit ${limit})` };
  const positions = triangles.flatMap((triangle) => triangle.flat());
  return {
    ok: true,
    body: {
      id: entity.id,
      kind: 'entity',
      label: entity.id,
      mesh: { positions, indices: Array.from({ length: positions.length / 3 }, (_, k) => k) },
      samples: triangles.slice(0, 1).map((triangle) => triangle[0]),
    },
  };
}

function boxBody(id: string, kind: 'element' | 'run', label: string, boxes: readonly OrientedBox[], limit: number): BodyOutcome {
  if (boxes.length === 0)
    return { ok: false, code: 'MIN_NO_GEOMETRY', message: `${label} has no clash body (its category is not checked for clashes)` };
  if (boxes.length * 12 > limit)
    return { ok: false, code: 'MIN_TOO_LARGE', message: `${label} has ${boxes.length} bodies (limit ${Math.floor(limit / 12)})` };
  return { ok: true, body: { id, kind, label, mesh: boxesMesh(boxes), boxes, samples: boxes.map((box) => boxCorners(box)[0] as Vec3) } };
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
