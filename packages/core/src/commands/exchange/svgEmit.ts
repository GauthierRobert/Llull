/** Imported SVG geometry (document space, y up) → 2D entities: exact kinds where one exists, a region with exact curves for closed curved outlines. */

import type { CurveSegment } from '../../model/curve';
import type { Entity, Vec2 } from '../../model/types';
import { arcGeometry, sampleProfile, segmentPoint } from '../../geometry/curveSegments';
import { loopDepths, regionLoopsIssue } from '../../geometry/region';
import { pointInPolygon, polygonArea, signedArea } from '../../lib/polygon';
import { nextId } from '../../lib/id';
import { newEntity } from '../entity/newEntity';
import type { Chain } from './svgChain';

/** Points of the largest region built from one `<path>` (a bigger set stays separate polylines: the validity check is quadratic). */
const MAX_REGION_POINTS = 4000;
/** Catmull-Rom spline samples per curved piece of an open curve. */
const SPLINE_STEPS = 8;

export type Primitive =
  | { readonly kind: 'line'; readonly start: Vec2; readonly end: Vec2 }
  | { readonly kind: 'rectangle'; readonly corner: Vec2; readonly width: number; readonly height: number }
  | { readonly kind: 'circle'; readonly center: Vec2; readonly radius: number }
  | { readonly kind: 'ellipse'; readonly center: Vec2; readonly radiusX: number; readonly radiusY: number }
  | { readonly kind: 'polyline'; readonly points: Vec2[]; readonly closed: boolean }
  | { readonly kind: 'chains'; readonly chains: Chain[]; readonly evenOdd: boolean };

/** Whole-import work budget: Σ n² of the region validity checks (quadratic each); past it outlines stay unvalidated closed polylines. */
export interface RegionBudget {
  pairs: number;
}
export const REGION_PAIR_BUDGET = 200_000_000;

export interface Appearance {
  readonly layerId: string;
  readonly color: string;
  readonly name: string | undefined;
}

export interface Emitted {
  readonly entity: Entity;
  /** Counted label of the summary. */
  readonly label: string;
}

const ORIGIN: [number, number, number] = [0, 0, 0];

function make<K extends Entity['kind']>(
  kind: K,
  geometry: Parameters<typeof newEntity<K>>[2],
  look: Appearance,
  position = ORIGIN,
): Entity {
  return newEntity(kind, nextId(kind), geometry, position, look.color, { layerId: look.layerId, name: look.name });
}

const lineOnly = (chain: Chain): boolean => chain.curves.every((piece) => piece.type === 'line');
const startPoints = (curves: readonly CurveSegment<Vec2>[]): Vec2[] => curves.map((piece) => piece.points[0] as Vec2);

/** A circular `arc` piece as an `arc` entity (counter-clockwise from start angle to end angle). */
function arcEntity(piece: CurveSegment<Vec2>, look: Appearance): Entity | null {
  const [a, b, c] = piece.points as [Vec2, Vec2, Vec2];
  const g = arcGeometry(a, b, c);
  if (g === null) return null;
  const clockwise = g.normal[2] < 0;
  const [from, to] = clockwise ? [c, a] : [a, c];
  const startAngle = Math.atan2(from[1] - g.center[1], from[0] - g.center[0]);
  const sweep = g.sweep;
  const endAngle = clockwise ? Math.atan2(to[1] - g.center[1], to[0] - g.center[0]) : startAngle + sweep;
  return make('arc', { center: [g.center[0], g.center[1]], radius: g.radius, startAngle, endAngle }, look);
}

function openChain(chain: Chain, look: Appearance): Emitted[] {
  const out: Emitted[] = [];
  const lines: Vec2[] = [];
  const beziers: Vec2[] = [];
  const flushLines = (): void => {
    if (lines.length === 2) out.push({ entity: make('line', { start: lines[0] as Vec2, end: lines[1] as Vec2 }, look), label: 'line' });
    else if (lines.length > 2) out.push({ entity: make('polyline', { points: [...lines], closed: false }, look), label: 'polyline' });
    lines.length = 0;
  };
  const flushBeziers = (): void => {
    if (beziers.length >= 2)
      out.push({ entity: make('spline', { points: [...beziers], closed: false }, look), label: 'spline (curve, sampled)' });
    beziers.length = 0;
  };
  for (const piece of chain.curves) {
    if (piece.type === 'line') {
      flushBeziers();
      if (lines.length === 0) lines.push(piece.points[0]);
      lines.push(piece.points[1]);
      continue;
    }
    flushLines();
    if (piece.type === 'bezier' || piece.type === 'ellipse') {
      if (beziers.length === 0) beziers.push(piece.points[0]);
      for (let k = 1; k <= SPLINE_STEPS; k++) {
        const [x, y] = segmentPoint(piece, k / SPLINE_STEPS);
        beziers.push([x, y]);
      }
      continue;
    }
    flushBeziers();
    const arc = piece.type === 'arc' ? arcEntity(piece, look) : null;
    if (arc !== null) out.push({ entity: arc, label: 'arc' });
  }
  flushLines();
  flushBeziers();
  return out;
}

const polylineOf = (points: Vec2[], look: Appearance, label: string): Emitted => ({
  entity: make('polyline', { points, closed: true }, look),
  label,
});

/** One closed outline on its own: a closed polyline (straight pieces) or a one-loop region with exact curves. */
function closedChain(chain: Chain, look: Appearance, env: Env): Emitted[] {
  if (lineOnly(chain))
    return chain.curves.length >= 3 ? [polylineOf(startPoints(chain.curves), look, 'closed polyline')] : openChain(chain, look);
  const region = regionOf([chain], look, env);
  if (region === 'budget') return [polylineOf(sampleProfile(chain.curves), look, 'closed polyline (not validated: work budget)')];
  return region ?? [polylineOf(sampleProfile(chain.curves), look, 'closed polyline (curves flattened)')];
}

/** Per-import context of the emitters. */
interface Env {
  readonly budget: RegionBudget;
  /** `fill-rule="evenodd"`: any nesting is a valid region; the default `nonzero` needs each nested loop to wind against its container. */
  readonly evenOdd: boolean;
}

/** Nonzero fill: a loop inside another is a hole only when it winds the other way (even depth = same way as the outermost). */
function holesAreOpposite(loops: readonly Vec2[][]): boolean {
  const depths = loopDepths(loops);
  return loops.every((loop, i) => {
    const depth = depths[i] as number;
    if (depth === 0) return true;
    const probe = loop[0] as Vec2;
    return loops.every(
      (other, j) => j === i || depths[j] !== depth - 1 || !pointInPolygon(probe, other) || signedArea(other) * signedArea(loop) < 0,
    );
  });
}

/** A region of the closed chains (largest loop first, exact curves kept), null when they are not a valid region, 'budget' when the size / work budget stopped the validity check. */
function regionOf(chains: readonly Chain[], look: Appearance, env: Env): Emitted[] | 'budget' | null {
  const loops = chains.map((chain) => (lineOnly(chain) ? startPoints(chain.curves) : sampleProfile(chain.curves)));
  const points = loops.reduce((sum, loop) => sum + loop.length, 0);
  if (points > MAX_REGION_POINTS || env.budget.pairs + points * points > REGION_PAIR_BUDGET) return 'budget';
  env.budget.pairs += points * points;
  const order = loops.map((_, i) => i).sort((a, b) => polygonArea(loops[b] as Vec2[]) - polygonArea(loops[a] as Vec2[]));
  const sorted = order.map((i) => loops[i] as Vec2[]);
  if (
    regionLoopsIssue(
      sorted,
      order.map((i) => !lineOnly(chains[i] as Chain)),
    ) !== null
  )
    return null;
  if (!env.evenOdd && !holesAreOpposite(sorted)) return null;
  const curves = order.map((i) => (chains[i] as Chain).curves);
  return [{ entity: make('region', { loops: sorted, curves }, look), label: 'region' }];
}

function chainsEntities(chains: readonly Chain[], look: Appearance, env: Env): Emitted[] {
  const closed = chains.filter((chain) => chain.closed);
  const open = chains.filter((chain) => !chain.closed);
  const curved = closed.some((chain) => !lineOnly(chain));
  const region = closed.length >= 2 || curved ? regionOf(closed, look, env) : null;
  const grouped = region === 'budget' ? null : region;
  return [...open.flatMap((chain) => openChain(chain, look)), ...(grouped ?? closed.flatMap((chain) => closedChain(chain, look, env)))];
}

/** Entities of one imported shape (none for an empty / degenerate one). */
export function primitiveEntities(primitive: Primitive, look: Appearance, budget: RegionBudget): Emitted[] {
  switch (primitive.kind) {
    case 'line':
      return [{ entity: make('line', { start: primitive.start, end: primitive.end }, look), label: 'line' }];
    case 'rectangle':
      return [
        {
          entity: make('rectangle', { width: primitive.width, height: primitive.height }, look, [
            primitive.corner[0],
            primitive.corner[1],
            0,
          ]),
          label: 'rectangle',
        },
      ];
    case 'circle':
      return [{ entity: make('circle', { center: primitive.center, radius: primitive.radius }, look), label: 'circle' }];
    case 'ellipse':
      return [
        {
          entity: make('ellipse', { center: primitive.center, radiusX: primitive.radiusX, radiusY: primitive.radiusY }, look),
          label: 'ellipse',
        },
      ];
    case 'polyline':
      return [
        {
          entity: make('polyline', { points: primitive.points, closed: primitive.closed }, look),
          label: primitive.closed ? 'closed polyline' : 'polyline',
        },
      ];
    case 'chains':
      return chainsEntities(primitive.chains, look, { budget, evenOdd: primitive.evenOdd });
  }
}
