/**
 * Bodies of the assembly connections (FR-S3P-48, S3P-STR-04): oriented plate boxes at the connected end, from the derived detail, for the display mesh, the clash source and IFC.
 * Nominal placement (sizes from the rule table, positioned on the member web / support face), not a fabrication detail.
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, scale3 } from '@lib/vec3';
import type { OrientedBox } from '../../clash/clashBoxes';
import { outwardOf, type DerivedConnection } from './derive';
import type { SteelConnection } from './model';
import type { MemberGeo } from './nodes';

export interface ConnectionBody {
  readonly part: string;
  readonly box: OrientedBox;
}

/** A box with its section axes `a`, `b` and length axis `c` (the third axis is derived orthonormal). */
function box(center: Vec3, a: Vec3, b: Vec3, c: Vec3, half: Vec3): OrientedBox {
  return { center, axes: [a, b, c], half };
}

/** The plate / angle boxes of a connection, or [] for a frame connection or when nothing is derived. */
export function connectionBodies(connection: SteelConnection, geo: MemberGeo, derived: DerivedConnection): ConnectionBody[] {
  const { detail } = derived;
  if (detail === null) return [];
  const e = outwardOf(geo, connection.end);
  const { u, v } = geo;
  const end = derived.nodeMm;
  const [web, h, b, tf] = [geo.profile.tw, geo.profile.h, geo.profile.b, geo.profile.tf];
  const at = (...terms: Array<[Vec3, number]>): Vec3 => terms.reduce<Vec3>((sum, [axis, amount]) => add3(sum, scale3(axis, amount)), end);
  switch (connection.kind) {
    case 'shear_clip': {
      const [leg, t, length] = [detail.angleLegMm ?? 0, detail.angleThicknessMm ?? 0, detail.lengthMm ?? 0];
      return ([-1, 1] as const).flatMap((side) => [
        { part: `angle-${side}-web`, box: box(at([e, -leg / 2], [u, side * (web / 2 + t / 2)]), u, v, e, [t / 2, length / 2, leg / 2]) },
        {
          part: `angle-${side}-support`,
          box: box(at([e, t / 2], [u, side * (web / 2 + t + leg / 2 - t)]), u, v, e, [leg / 2, length / 2, t / 2]),
        },
      ]);
    }
    case 'fin_plate': {
      const [t, w, ph] = [detail.plateThicknessMm ?? 0, detail.plateWidthMm ?? 0, detail.plateHeightMm ?? 0];
      return [{ part: 'fin', box: box(at([e, -w / 2 + 10], [u, web / 2 + t / 2]), u, v, e, [t / 2, ph / 2, w / 2]) }];
    }
    case 'gusset': {
      const [t, w, ph] = [detail.plateThicknessMm ?? 0, detail.plateWidthMm ?? 0, detail.plateHeightMm ?? 0];
      return [{ part: 'gusset', box: box(at([e, -w / 2]), u, v, e, [t / 2, ph / 2, w / 2]) }];
    }
    case 'splice': {
      const length = detail.lengthMm ?? 0;
      const t = detail.plateThicknessMm ?? 0;
      return [
        ...([-1, 1] as const).map((side) => ({
          part: `flange-${side}`,
          box: box(at([v, side * (h / 2 + t / 2)]), u, v, e, [b / 2, t / 2, length / 2]),
        })),
        ...([-1, 1] as const).map((side) => ({
          part: `web-${side}`,
          box: box(at([u, side * (web / 2 + t / 2)]), u, v, e, [t / 2, Math.max(1, h / 2 - tf - 10), 150]),
        })),
      ];
    }
    case 'frame':
      return [];
  }
}

/** Indexed triangle mesh of an oriented box (outward faces). */
export function boxMesh(oriented: OrientedBox): { positions: number[]; indices: number[] } {
  const corners: Vec3[] = [];
  for (const [sa, sb, sc] of [
    [-1, -1, -1],
    [1, -1, -1],
    [1, 1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
    [1, -1, 1],
    [1, 1, 1],
    [-1, 1, 1],
  ] as const)
    corners.push(
      add3(
        oriented.center,
        add3(
          add3(scale3(oriented.axes[0], sa * oriented.half[0]), scale3(oriented.axes[1], sb * oriented.half[1])),
          scale3(oriented.axes[2], sc * oriented.half[2]),
        ),
      ),
    );
  const handed =
    cross3(oriented.axes[0], oriented.axes[1])[0] * oriented.axes[2][0] +
      cross3(oriented.axes[0], oriented.axes[1])[1] * oriented.axes[2][1] +
      cross3(oriented.axes[0], oriented.axes[1])[2] * oriented.axes[2][2] >=
    0;
  const quads = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [1, 2, 6, 5],
    [3, 0, 4, 7],
  ];
  const indices = quads.flatMap(([p, q, r, s]) => (handed ? [p, q, r, p, r, s] : [p, r, q, p, s, r]) as number[]);
  return { positions: corners.flatMap((corner) => corner), indices };
}
