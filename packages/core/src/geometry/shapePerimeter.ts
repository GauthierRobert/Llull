/** Length of the outline of a 2D shape (total length for open shapes). */

import type { Entity } from '../model/types';
import { chainLength } from './curveSegments';
import { distance, polygonPerimeter } from '../lib/polygon';
import { elementAt } from '../lib/elementAt';
import { positiveSweep } from '../lib/angle';

/**
 * Perimeter of a line, polyline (closed adds last to first), rectangle, circle, arc (CCW sweep, start === end is a full circle) or region
 * (outer loop plus every hole); null for every other entity.
 */
export function shapePerimeter(e: Entity): number | null {
  switch (e.kind) {
    case 'line':
      return distance(e.start, e.end);
    case 'polyline':
      return e.closed
        ? polygonPerimeter(e.points)
        : e.points.reduce((sum, p, i, pts) => (i === 0 ? 0 : sum + distance(elementAt(pts, i - 1), p)), 0);
    case 'rectangle':
      return 2 * (e.width + e.height);
    case 'circle':
      return 2 * Math.PI * e.radius;
    case 'arc':
      return e.radius * positiveSweep(e.endAngle - e.startAngle);
    case 'region':
      return e.loops.reduce((sum, loop, i) => {
        const chain = e.curves?.[i];
        return sum + (chain === undefined ? polygonPerimeter(loop) : chainLength(chain));
      }, 0);
    default:
      return null;
  }
}
