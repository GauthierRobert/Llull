import type { PolylineEntity, SplineEntity, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z, looseVec2 } from '../schema';
import { entityOfKind } from '../entity/entityOfKind';
import { replaceEntity } from '../entity/entityOps';
import { changed, noop } from '../noop';
import { MAX_PROFILE_POINTS } from '../limits';
import { type IndexRemap, deleteRemap, insertRemap, remapDimensionRefs, remapNote } from '../draw2d/dimensionRemap';

const vertexIndex = (description: string): z.ZodNumber => z.number().int().min(0).describe(description);

const vertexOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('move').describe("'move': put vertex `index` at `to`."),
    index: vertexIndex('0-based index of the vertex to move (in the vertex list as left by the previous ops).'),
    to: looseVec2('New position [x, y] in the entity local work-plane coordinates (same frame as the stored points).'),
  }),
  z.object({
    op: z.literal('insert').describe("'insert': add a vertex `point` after vertex `afterIndex`."),
    afterIndex: vertexIndex(
      '0-based index of the vertex the new one follows. The last index appends (open) or splits the closing segment (closed). ' +
        'The new vertex gets index afterIndex + 1.',
    ),
    point: looseVec2('Position [x, y] of the new vertex in the entity local work-plane coordinates.'),
  }),
  z.object({
    op: z.literal('delete').describe("'delete': remove vertex `index`."),
    index: vertexIndex('0-based index of the vertex to remove. Later vertices shift down by one.'),
  }),
]);

type VertexOp = z.infer<typeof vertexOp>;
type PointSeries = PolylineEntity | SplineEntity;

/** Fewest vertices the shape may keep: 2 open, 3 closed. */
const minVertices = (closed: boolean): number => (closed ? 3 : 2);

const isFinitePoint = (value: ReadonlyArray<number>): boolean => value.length === 2 && value.every(Number.isFinite);

const COINCIDENT_TOLERANCE = 1e-9;

/** True when vertices `a` and `b` (cyclic indices) of a shape with a closing segment `closed` sit on the same spot. */
function coincide(points: ReadonlyArray<Vec2>, closed: boolean, a: number, b: number): boolean {
  const count = points.length;
  if (count < 2 || (!closed && (a < 0 || b >= count || a >= count || b < 0))) return false;
  const p = points[((a % count) + count) % count] as Vec2;
  const q = points[((b % count) + count) % count] as Vec2;
  return Math.hypot(p[0] - q[0], p[1] - q[1]) <= COINCIDENT_TOLERANCE;
}

/** Name of the zero-length segment `op` created next to `at` (the touched vertex; for a delete, the vertex now at that index), or null. */
function zeroLengthAt(points: ReadonlyArray<Vec2>, closed: boolean, op: VertexOp, at: number): string | null {
  const before = coincide(points, closed, at - 1, at);
  const after = op.op !== 'delete' && coincide(points, closed, at, at + 1);
  return before || after ? `it would make two consecutive vertices coincide near index ${at}` : null;
}

/** The vertex list after `op`, or the named reason it is refused. */
function applyOp(points: ReadonlyArray<Vec2>, closed: boolean, op: VertexOp): Vec2[] | string {
  const count = points.length;
  if (op.op === 'insert') {
    if (!isFinitePoint(op.point)) return `point must be two finite numbers [x, y]`;
    if (op.afterIndex >= count) return `afterIndex ${op.afterIndex} is out of range (0..${count - 1})`;
    if (count + 1 > MAX_PROFILE_POINTS) return `inserting would exceed MAX_PROFILE_POINTS (${MAX_PROFILE_POINTS})`;
    const grown: Vec2[] = [...points.slice(0, op.afterIndex + 1), [op.point[0], op.point[1]], ...points.slice(op.afterIndex + 1)];
    return zeroLengthAt(grown, closed, op, op.afterIndex + 1) ?? grown;
  }
  if (op.index >= count) return `index ${op.index} is out of range (0..${count - 1})`;
  if (op.op === 'delete') {
    const floor = minVertices(closed);
    if (count - 1 < floor)
      return `deleting would leave ${count - 1} vertices; a ${closed ? 'closed' : 'open'} shape needs at least ${floor}`;
    const shrunk = points.filter((_, i) => i !== op.index);
    return zeroLengthAt(shrunk, closed, op, op.index) ?? shrunk;
  }
  if (!isFinitePoint(op.to)) return `to must be two finite numbers [x, y]`;
  const moved = points.map((p, i): Vec2 => (i === op.index ? [op.to[0], op.to[1]] : p));
  return zeroLengthAt(moved, closed, op, op.index) ?? moved;
}

/**
 * @affects updates 1 polyline or spline entity (its `points`; id, closed flag, position and style unchanged)
 * @invariant ops apply in order on the evolving vertex list; the call is atomic (any refused op leaves the document unchanged)
 * @invariant no op leaves two consecutive vertices coincident (closing pair included, tolerance 1e-9)
 * @invariant open shapes keep >= 2 vertices, closed ones >= 3; at most MAX_PROFILE_POINTS; splines are Catmull-Rom through the points
 * @failure missing id / not a polyline or spline / empty ops / out-of-range index / non-finite point / minimum count -> no-op, affected:[]
 */
export const editVertices = defineCommand({
  name: 'edit_vertices',
  description:
    'Edit the vertices of a polyline or spline in place: move, insert or delete vertices in one atomic call (the entity keeps its id, ' +
    'closed flag, position and style). For a spline the vertices are its through-points (fit points; the curve is a Catmull-Rom ' +
    'interpolation, there is no degree or knot vector). Polylines have straight segments only (no bulge/arc segments). ' +
    'Coordinates are in the entity local work-plane frame (the same frame as draw_polyline / draw_spline points). ' +
    'ops run in order, each on the vertex list left by the previous one; if any op is invalid the whole call is refused and nothing changes. ' +
    'Refused: deleting below 2 vertices (open) or 3 (closed), an op that leaves two consecutive vertices (the closing pair included) on the same spot, indices out of range, other entity kinds. ' +
    'Single edits are a one-element ops array: [{op:"move",index:2,to:[1,1]}], [{op:"insert",afterIndex:0,point:[1,0]}], [{op:"delete",index:1}].',
  params: z.object({
    id: z.string().describe('Id of the polyline or spline entity to edit.'),
    ops: z.array(vertexOp).min(1).max(1000).describe('Vertex operations applied in order (1..1000). Each is move, insert or delete.'),
  }),
  run: (doc, { id, ops }): CommandResult => {
    const entity = entityOfKind(doc, id, ['polyline', 'spline']);
    if (typeof entity === 'string') return noop(doc, `edit_vertices: ${entity}.`);
    let points: Vec2[] = [...entity.points];
    const remaps: IndexRemap[] = [];
    for (const [i, op] of ops.entries()) {
      const next = applyOp(points, entity.closed, op);
      if (typeof next === 'string') return noop(doc, `edit_vertices: op ${i} (${op.op}) refused — ${next}; nothing changed.`);
      if (op.op === 'insert') remaps.push(insertRemap(op.afterIndex));
      if (op.op === 'delete') remaps.push(deleteRemap(op.index, points.length, entity.closed));
      points = next;
    }
    const edited: PointSeries = { ...entity, points };
    const counts = { move: 0, insert: 0, delete: 0 };
    for (const op of ops) counts[op.op] += 1;
    const remap = remapDimensionRefs(replaceEntity(doc, edited), id, remaps);
    const result = changed(
      remap.document,
      `Edited ${entity.kind} ${id}: ${counts.move} moved, ${counts.insert} inserted, ${counts.delete} deleted — ${entity.points.length} → ${points.length} vertices${entity.closed ? ' (closed)' : ''}.${remapNote(remap)}`,
      [id, ...remap.remapped, ...remap.broken],
    );
    return { ...result, data: { id, kind: entity.kind, closed: entity.closed, vertexCount: points.length, ...counts } };
  },
});
