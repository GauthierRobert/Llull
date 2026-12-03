/** Slab boundaries by reference to grid axes and steel members (S3P-STR-06): the outline derivation, shared by add_slab_by_boundary, the regeneration and the load validation. */

import type { Vec2 } from '@core/model/types';
import type { BuildingModel, SlabEdge, SlabElement } from '@aec/building/types';
import { isValidPolygon } from '@lib/polygon';
import { sameRing } from '../../shared/duplicates';
import { withElement } from '../model';

/** Bounds shared by the command and the load validation. */
export const SLAB_EDGES_MIN = 3;
export const SLAB_EDGES_MAX = 64;
export const SLAB_EDGE_OFFSET_MAX = 1e7;

type Line = { readonly a: Vec2; readonly b: Vec2 };

/** The plan line an edge refers to, or null for an unknown / vertical / degenerate reference. */
export function lineOf(building: BuildingModel, edge: SlabEdge): Line | null {
  if (edge.kind === 'line') return { a: edge.start, b: edge.end };
  const element = building.elements[edge.kind === 'grid' ? edge.gridId : edge.memberId];
  if (edge.kind === 'grid' && element?.category === 'grid') return { a: element.start, b: element.end };
  if (edge.kind === 'member' && element?.category === 'member') {
    const line: Line = { a: [element.start[0], element.start[1]], b: [element.end[0], element.end[1]] };
    return line.a[0] === line.b[0] && line.a[1] === line.b[1] ? null : line;
  }
  return null;
}

const signedArea = (points: ReadonlyArray<Vec2>): number =>
  points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length] as Vec2;
    return sum + (point[0] * next[1] - next[0] * point[1]) / 2;
  }, 0);

function intersection(first: Line, second: Line): Vec2 | null {
  const d1: Vec2 = [first.b[0] - first.a[0], first.b[1] - first.a[1]];
  const d2: Vec2 = [second.b[0] - second.a[0], second.b[1] - second.a[1]];
  const [length1, length2] = [Math.hypot(d1[0], d1[1]), Math.hypot(d2[0], d2[1])];
  const denominator = d1[0] * d2[1] - d1[1] * d2[0];
  if (!(length1 > 0 && length2 > 0) || Math.abs(denominator) < 1e-9 * length1 * length2) return null;
  const t = ((second.a[0] - first.a[0]) * d2[1] - (second.a[1] - first.a[1]) * d2[0]) / denominator;
  return [first.a[0] + t * d1[0], first.a[1] + t * d1[1]];
}

/** Vertex i = the meeting of edge i and edge i + 1 (so edge i runs from vertex i - 1 to vertex i). */
function vertices(lines: ReadonlyArray<Line>): Vec2[] | null {
  const points: Vec2[] = [];
  for (let index = 0; index < lines.length; index++) {
    const point = intersection(lines[index] as Line, lines[(index + 1) % lines.length] as Line);
    if (point === null) return null;
    points.push(point);
  }
  return points;
}

/**
 * The outline of a closed edge loop: the lines meet at the vertices, then every line moves by its offset along the outward normal.
 * @failure parallel consecutive edges / degenerate or zero-area loop -> null
 */
function boundaryFromLines(lines: ReadonlyArray<Line>, offsets: ReadonlyArray<number>): Vec2[] | null {
  const base = vertices(lines);
  if (base === null || !isValidPolygon(base)) return null;
  if (offsets.every((offset) => offset === 0)) return base;
  const sign = signedArea(base) > 0 ? 1 : -1;
  const moved = lines.map((line, index): Line | null => {
    const from = base[(index - 1 + base.length) % base.length] as Vec2;
    const to = base[index] as Vec2;
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (!(length > 0)) return null;
    const normal: Vec2 = [(sign * (to[1] - from[1])) / length, (-sign * (to[0] - from[0])) / length];
    const offset = offsets[index] as number;
    return {
      a: [line.a[0] + normal[0] * offset, line.a[1] + normal[1] * offset],
      b: [line.b[0] + normal[0] * offset, line.b[1] + normal[1] * offset],
    };
  });
  if (moved.some((line) => line === null)) return null;
  const result = vertices(moved as Line[]);
  return result !== null && isValidPolygon(result) && Math.sign(signedArea(result)) === sign ? result : null;
}

/** The outline of `edges`, or null when a reference is missing or the loop is degenerate. */
export function resolveEdges(building: BuildingModel, edges: ReadonlyArray<SlabEdge>): Vec2[] | null {
  const lines = edges.map((edge) => lineOf(building, edge));
  if (lines.some((line) => line === null)) return null;
  return boundaryFromLines(
    lines as Line[],
    edges.map((edge) => edge.offset),
  );
}

/** Edges whose reference is gone are frozen into fixed lines through the previous outline's vertices (the slab keeps its shape there). */
function frozenEdges(building: BuildingModel, slab: SlabElement, edges: ReadonlyArray<SlabEdge>): SlabEdge[] {
  return edges.map((edge, index): SlabEdge => {
    if (lineOf(building, edge) !== null) return edge;
    const from = slab.boundary[(index - 1 + slab.boundary.length) % slab.boundary.length] as Vec2;
    return { kind: 'line', start: from, end: slab.boundary[index] as Vec2, offset: 0 };
  });
}

const sameEdges = (a: ReadonlyArray<SlabEdge>, b: ReadonlyArray<SlabEdge>): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Re-derives the outline of every slab that has `edges` from the grid axes and members they name (the building is returned unchanged when nothing moved).
 * @invariant an edge whose grid / member is gone is frozen into a fixed line (the slab keeps its shape there); a loop that degenerates keeps the previous outline
 */
export function rederiveSlabBoundaries(building: BuildingModel): BuildingModel {
  let next = building;
  for (const slab of Object.values(building.elements)) {
    if (slab.category !== 'slab' || slab.edges === undefined || slab.edges.length !== slab.boundary.length) continue;
    const edges = frozenEdges(building, slab, slab.edges);
    const outline = resolveEdges(building, edges);
    if (outline === null) continue;
    if (sameRing(outline, slab.boundary) && sameEdges(edges, slab.edges)) continue;
    next = withElement(next, { ...slab, boundary: outline, edges });
  }
  return next;
}

/** The edges of a slab after a plan translation: fixed lines move; the slab keeps its references only when every referenced grid / member moved with it. */
export function translatedSlabEdges(slab: SlabElement, moved: ReadonlySet<string>, dx: number, dy: number): SlabEdge[] | undefined {
  const edges = slab.edges;
  if (edges === undefined) return undefined;
  const followed = edges.every((edge) => edge.kind === 'line' || moved.has(edge.kind === 'grid' ? edge.gridId : edge.memberId));
  if (!followed) return undefined;
  return edges.map(
    (edge): SlabEdge =>
      edge.kind === 'line' ? { ...edge, start: [edge.start[0] + dx, edge.start[1] + dy], end: [edge.end[0] + dx, edge.end[1] + dy] } : edge,
  );
}
