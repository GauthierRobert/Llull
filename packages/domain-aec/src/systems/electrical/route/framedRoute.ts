/** `route_containment` inputs read in a coordinate frame: `from.point`, directions and legs converted to world once (S3P-CRD-02). */

import type { Vec3 } from '@core/model/vectors';
import { routeDirection, routePoint, type RouteBasis } from '../../coordinates/routeFrame';
import type { Compass } from '../../shared/linearRoute';

interface FramedShape {
  readonly from: { readonly point?: readonly number[] | undefined; readonly direction?: readonly number[] | undefined };
  readonly legs: readonly { readonly direction: Compass | readonly number[] }[];
}

/** The params in world axes and the world start point (null when `from` is not a point); a string is the refusal reason. */
export function framedRoute<P extends FramedShape>(
  basis: RouteBasis,
  params: P,
): { readonly params: P; readonly start: Vec3 | undefined } | string {
  const { point, direction } = params.from;
  let start: Vec3 | undefined;
  if (direction !== undefined && direction.length !== 3) return 'from.direction must be [dx, dy, dz]';
  if (point !== undefined) {
    if (point.length !== 3) return 'from.point must be [x, y, z]';
    const world = routePoint(basis, [point[0] as number, point[1] as number, point[2] as number]);
    if (typeof world === 'string') return world;
    start = world;
  }
  return {
    start,
    params: {
      ...params,
      from: {
        ...params.from,
        ...(start === undefined ? {} : { point: start }),
        ...(direction === undefined ? {} : { direction: routeDirection(basis, direction as Vec3) }),
      },
      legs: params.legs.map((leg) => ({ ...leg, direction: routeDirection(basis, leg.direction) })),
    },
  };
}
