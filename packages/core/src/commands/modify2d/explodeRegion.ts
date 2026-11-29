import type { CurveSegment } from '../../model/curve';
import type { Entity, RegionEntity, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { codedRejection } from '../noop';
import { nextId } from '../../lib/id';
import { referenceSuffix, withEntities, withoutEntities } from '../entity/entityOps';
import { newEntity } from '../entity/newEntity';
import { arcGeometry, sampleChain } from '../../geometry/curveSegments';

type Chain = ReadonlyArray<CurveSegment<Vec2>>;

/** What one loop explodes into, before ids: kind + geometry. */
type Piece =
  | { readonly kind: 'line'; readonly start: Vec2; readonly end: Vec2 }
  | { readonly kind: 'polyline'; readonly points: Vec2[]; readonly closed: boolean }
  | { readonly kind: 'arc'; readonly center: Vec2; readonly radius: number; readonly startAngle: number; readonly endAngle: number }
  | { readonly kind: 'circle'; readonly center: Vec2; readonly radius: number };

const flat = (points: ReadonlyArray<readonly number[]>): Vec2[] => points.map((point): Vec2 => [point[0] as number, point[1] as number]);

/** The arc through three points as a counter-clockwise arc entity piece; null for collinear points. */
function arcPiece(segment: CurveSegment<Vec2>): Piece | null {
  const [start, through, end] = segment.points as readonly [Vec2, Vec2, Vec2];
  const g = arcGeometry(start, through, end);
  if (g === null) return null;
  const angleOf = (point: Vec2): number => Math.atan2(point[1] - g.center[1], point[0] - g.center[0]);
  const center: Vec2 = [g.center[0], g.center[1]];
  const ccw = g.normal[2] >= 0;
  return {
    kind: 'arc',
    center,
    radius: g.radius,
    startAngle: ccw ? angleOf(start) : angleOf(end),
    endAngle: ccw ? angleOf(end) : angleOf(start),
  };
}

/** Two arcs of one circle that together turn a full circle (what a circle's chain is). */
function circlePiece(chain: Chain): Piece | null {
  if (chain.length !== 2 || chain.some((segment) => segment.type !== 'arc')) return null;
  const [a, b] = chain.map((segment) => arcGeometry(...(segment.points as readonly [Vec2, Vec2, Vec2])));
  if (a === undefined || b === undefined || a === null || b === null) return null;
  const tolerance = 1e-9 * Math.max(1, a.radius);
  const same = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) <= tolerance && Math.abs(a.radius - b.radius) <= tolerance;
  return same && Math.abs(a.sweep + b.sweep - 2 * Math.PI) <= 1e-9 && a.normal[2] * b.normal[2] > 0
    ? { kind: 'circle', center: [a.center[0], a.center[1]], radius: a.radius }
    : null;
}

/** A run of straight segments as one line (single) or one open polyline. */
function lineRun(run: CurveSegment<Vec2>[]): Piece {
  const points = [...run.map((segment) => segment.points[0]), (run[run.length - 1] as CurveSegment<Vec2>).points[1]] as Vec2[];
  return points.length === 2
    ? { kind: 'line', start: points[0] as Vec2, end: points[1] as Vec2 }
    : { kind: 'polyline', points, closed: false };
}

/** Pieces of one closed chain: exact lines / arcs / a circle, and the tessellation of curves no 2D kind holds (Béziers, ellipse quarters). */
function chainPieces(chain: Chain): { pieces: Piece[]; approximated: number } {
  const circle = circlePiece(chain);
  if (circle !== null) return { pieces: [circle], approximated: 0 };
  if (chain.every((segment) => segment.type === 'line'))
    return { pieces: [{ kind: 'polyline', points: chain.map((segment) => segment.points[0]) as Vec2[], closed: true }], approximated: 0 };
  if (chain.every((segment) => segment.type === 'bezier' || segment.type === 'ellipse'))
    return { pieces: [{ kind: 'polyline', points: flat(sampleChain(chain, true)), closed: true }], approximated: chain.length };
  const pieces: Piece[] = [];
  let approximated = 0;
  let lines: CurveSegment<Vec2>[] = [];
  let curves: CurveSegment<Vec2>[] = [];
  const flush = (): void => {
    if (lines.length > 0) pieces.push(lineRun(lines));
    if (curves.length > 0) {
      pieces.push({ kind: 'polyline', points: flat(sampleChain(curves, false)), closed: false });
      approximated += curves.length;
    }
    [lines, curves] = [[], []];
  };
  for (const segment of chain) {
    if (segment.type === 'line') {
      if (curves.length > 0) flush();
      lines.push(segment);
    } else if (segment.type === 'arc') {
      flush();
      pieces.push(arcPiece(segment) ?? lineRun([{ type: 'line', points: [segment.points[0], segment.points[2]] }]));
    } else {
      if (lines.length > 0) flush();
      curves.push(segment);
    }
  }
  flush();
  return { pieces, approximated };
}

/** Pieces of every loop of `region`: the exact chain when it has one, else the loop polygon as a closed polyline. */
function regionPieces(region: RegionEntity): { pieces: Piece[]; approximated: number } {
  const all = region.loops.map((loop, index) => {
    const chain = region.curves?.[index];
    return chain === undefined
      ? { pieces: [{ kind: 'polyline', points: [...loop], closed: true } as Piece], approximated: 0 }
      : chainPieces(chain);
  });
  return { pieces: all.flatMap((one) => one.pieces), approximated: all.reduce((sum, one) => sum + one.approximated, 0) };
}

/**
 * @affects removes 1 region, creates one line / arc / circle / polyline entity per boundary piece of every loop (outer + holes); the hatch is dropped
 * @invariant lines and arcs keep their exact geometry, a circle loop becomes one circle, consecutive straight pieces one polyline (a loop of only
 *   straight edges one closed polyline); Béziers / ellipse quarters, which no 2D kind holds exactly, become tessellated polylines; new entities
 *   take the region's position, rotation, layer and colour; ids are step-scoped
 * @failure unknown id -> REGION_ENTITY_NOT_FOUND; not a region -> REGION_WRONG_KIND -> no-op, affected:[]
 */
export const explodeRegion = defineCommand({
  name: 'explode_region',
  description:
    'Explode a region (hatched area, kind "region") into its boundary loops as ordinary 2D entities and remove the region together with its hatch: ' +
    'the outer boundary and every hole / island loop become lines, arcs, circles and polylines (a circle loop becomes one circle; lines and arcs of ' +
    'an exact boundary are kept exact, consecutive straight pieces join into one polyline, a loop of only straight edges is one closed polyline). ' +
    'Béziers and ellipse quarters (ellipse boundaries) have no exact 2D kind and become tessellated polylines (the summary counts them). ' +
    'The new entities sit at the region position / rotation, on its layer and colour. Refusals carry a code: REGION_ENTITY_NOT_FOUND, REGION_WRONG_KIND.',
  params: z.object({ id: z.string().describe('Id of the region to explode.') }),
  run: (doc, { id }): CommandResult => {
    const region = doc.entities[id];
    if (region === undefined)
      return codedRejection(doc, 'explode_region', 'REGION_ENTITY_NOT_FOUND', `no entity "${id}"`, 'Pass the id of an existing region.', [
        id,
      ]);
    if (region.kind !== 'region')
      return codedRejection(
        doc,
        'explode_region',
        'REGION_WRONG_KIND',
        `entity "${id}" is a ${region.kind}, not a region`,
        region.kind === 'polyline' ? 'Use explode_polyline for a polyline.' : 'Pass a region id.',
        [id],
      );
    const { pieces, approximated } = regionPieces(region);
    const { document: base, prunedReferences } = withoutEntities(doc, new Set([id]));
    const { position, rotation, color, layerId } = region;
    const placement = { rotation, layerId };
    const created: Entity[] = pieces.map((piece): Entity => {
      switch (piece.kind) {
        case 'line':
          return newEntity('line', nextId('line'), { start: piece.start, end: piece.end }, position, color, placement);
        case 'polyline':
          return newEntity('polyline', nextId('polyline'), { points: piece.points, closed: piece.closed }, position, color, placement);
        case 'arc':
          return newEntity(
            'arc',
            nextId('arc'),
            { center: piece.center, radius: piece.radius, startAngle: piece.startAngle, endAngle: piece.endAngle },
            position,
            color,
            placement,
          );
        case 'circle':
          return newEntity('circle', nextId('circle'), { center: piece.center, radius: piece.radius }, position, color, placement);
      }
    });
    const ids = created.map((entity) => entity.id);
    return {
      document: withEntities(base, created),
      summary:
        `explode_region: exploded region "${id}" into ${ids.length} entit${ids.length === 1 ? 'y' : 'ies'} ` +
        `(${[...new Set(created.map((entity) => entity.kind))].join(', ')}): [${ids.join(', ')}]` +
        `${approximated > 0 ? `; ${approximated} Bézier / ellipse segment(s) tessellated` : ''}.${referenceSuffix(prunedReferences)}`,
      affected: ids,
    };
  },
});
