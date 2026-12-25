/**
 * Volume, centroid and inertia of the curved solids whose integrals have a closed form: cone, torus, prism of a curved profile, revolution, round
 * section swept along a smooth path. Integrated from their own definition, never from the display triangles (which lose up to 10 % of the inertia
 * of a coarsely segmented revolution).
 */

import type { CurveSegment } from '../model/curve';
import type { Entity, Vec2, Vec3 } from '../model/types';
import { polar } from '../lib/arc';
import { matFromEulerXYZ } from '../lib/axisRotation';
import { applyEulerXYZ } from '../lib/eulerRotation';
import { elementAt } from '../lib/elementAt';
import { powInt } from '../lib/powInt';
import { add3, distance3, len3, scale3, sub3 } from '../lib/vec3';
import { chainMoment } from './chainMoments';
import { arcGeometry, mapSegment, segmentPoint, segmentTangent } from './curveSegments';
import { ellipseVelocity, integrateUnit } from './ellipseSegment';
import type { MassProperties } from './massProperties';
import { revolutionAxisIndex } from './revolution';
import { profileChain, revolutionIntegrals } from './revolutionMoments';
import { sweepAnalyticVolume } from './sweepEval/volume';

/** Volume, centroid and ∫(x - c)(x - c)ᵀ dV [xx, yy, zz, xy, xz, yz] in the local frame of the entity. */
interface LocalSolid {
  readonly volume: number;
  readonly centroid: Vec3;
  readonly second: readonly [number, number, number, number, number, number];
}

export interface ClosedFormMass {
  readonly properties: MassProperties;
  /** False when curved edges crossing a revolution axis were integrated on chords. */
  readonly exact: boolean;
}

/** `LocalSolid` from ∫1, ∫x and ∫x xᵀ about the local origin. */
function centred(volume: number, first: Vec3, [xx, yy, zz, xy, xz, yz]: LocalSolid['second']): LocalSolid | null {
  if (!(volume > 0)) return null;
  const c = scale3(first, 1 / volume);
  return {
    volume,
    centroid: c,
    second: [
      xx - volume * c[0] * c[0],
      yy - volume * c[1] * c[1],
      zz - volume * c[2] * c[2],
      xy - volume * c[0] * c[1],
      xz - volume * c[0] * c[2],
      yz - volume * c[1] * c[2],
    ],
  };
}

function cone({ radius, height }: Extract<Entity, { kind: 'cone' }>): LocalSolid {
  const volume = (Math.PI * radius * radius * height) / 3;
  const radial = (3 / 20) * volume * radius * radius;
  return { volume, centroid: [0, 0, height / 4], second: [radial, radial, (3 / 80) * volume * height * height, 0, 0, 0] };
}

function torus({ ringRadius, tubeRadius }: Extract<Entity, { kind: 'torus' }>): LocalSolid {
  const volume = 2 * Math.PI * Math.PI * ringRadius * tubeRadius * tubeRadius;
  const radial = volume * ((ringRadius * ringRadius) / 2 + (3 / 8) * tubeRadius * tubeRadius);
  return { volume, centroid: [0, 0, 0], second: [radial, radial, (volume * tubeRadius * tubeRadius) / 4, 0, 0, 0] };
}

/** Prism of a profile with exact curves; integrated about its first point, so a profile far from its origin loses no digits. */
function prism(e: Extract<Entity, { kind: 'extrusion' }>): LocalSolid | null {
  const [ox, oy] = elementAt(e.profile, 0);
  const chain = profileChain(e).map((segment) => mapSegment(segment, ([x, y]): Vec2 => [x - ox, y - oy]));
  const winding = Math.sign(chainMoment(chain, 0, 0));
  const moment = (p: number, q: number): number => winding * chainMoment(chain, p, q);
  const [area, x, y, h] = [moment(0, 0), moment(1, 0), moment(0, 1), e.depth];
  const solid = centred(
    area * h,
    [x * h, y * h, (area * h * h) / 2],
    [moment(2, 0) * h, moment(0, 2) * h, (area * powInt(h, 3)) / 3, moment(1, 1) * h, (x * h * h) / 2, (y * h * h) / 2],
  );
  return solid === null ? null : { ...solid, centroid: add3(solid.centroid, [ox, oy, 0]) };
}

/** Local axes (x, y, z) of the revolution coordinates u = r cos φ, v = r sin φ, z = axial, per dominant axis (`revolutionPolygons`). */
const REVOLUTION_AXES = [
  [2, 0, 1],
  [0, 2, 1],
  [0, 1, 2],
] as const;

type RevolutionShape = Pick<Extract<Entity, { kind: 'revolution' }>, 'profile' | 'curves' | 'angle' | 'axis'>;

function revolution(e: RevolutionShape): { solid: LocalSolid | null; exact: boolean } {
  const { volume, first, second, exact } = revolutionIntegrals(e);
  const [uu, vv, zz, uv, uz, vz] = second;
  const tensor = [
    [uu, uv, uz],
    [uv, vv, vz],
    [uz, vz, zz],
  ];
  const [i, j, k] = REVOLUTION_AXES[revolutionAxisIndex(e.axis)];
  const at = (a: number, b: number): number => elementAt(elementAt(tensor, a), b);
  return { solid: centred(volume, [first[i], first[j], first[k]], [at(i, i), at(j, j), at(k, k), at(i, j), at(i, k), at(j, k)]), exact };
}

/** A tube wider than its ring overlaps itself: the revolution of a circle that crosses the axis. */
function spindleTorus({ ringRadius, tubeRadius }: Extract<Entity, { kind: 'torus' }>): { solid: LocalSolid | null; exact: boolean } {
  const at = (quarter: number): Vec2 => polar([ringRadius, 0], tubeRadius, (quarter * Math.PI) / 2);
  const curves: CurveSegment<Vec2>[] = [
    { type: 'arc', points: [at(0), at(1), at(2)] },
    { type: 'arc', points: [at(2), at(3), at(0)] },
  ];
  return revolution({ profile: [at(0), at(1), at(2), at(3)], curves, axis: [0, 0, 1], angle: 2 * Math.PI });
}

/** |dP/dt| of a path segment. */
function speed(segment: CurveSegment<Vec3>, t: number): number {
  if (segment.type === 'ellipse') return len3(ellipseVelocity(segment.points, t));
  if (segment.type === 'arc') {
    const g = arcGeometry(...segment.points);
    if (g !== null) return g.radius * g.sweep;
  }
  if (segment.type === 'bezier') {
    const [p0, p1, p2, p3] = segment.points;
    const s = 1 - t;
    return 3 * len3(add3(add3(scale3(sub3(p1, p0), s * s), scale3(sub3(p2, p1), 2 * s * t)), scale3(sub3(p3, p2), t * t)));
  }
  return distance3(segment.points[0], elementAt<Vec3>(segment.points, segment.points.length - 1));
}

/**
 * Round (or annular) section of area A and second moment I about a diameter, swept normal to a smooth path C(s) of unit tangent T: the slab element is
 * (1 - κ u) dA ds, which integrates to ∫x dV = A∫C ds - I [T] and ∫x xᵀ dV = A∫C Cᵀ ds + I (L·1 + ∫T Tᵀ ds - [C Tᵀ + T Cᵀ]).
 */
function roundSweep(e: Extract<Entity, { kind: 'sweep' }>): LocalSolid | null {
  const { section, orientation } = e;
  const constant = e.area === undefined && e.scale === undefined && e.corners !== 'miter' && e.helix === undefined;
  if (section.shape !== 'circle' || !constant || orientation?.mode === 'fixed' || sweepAnalyticVolume(e) === null) return null;
  const [start, end] = [elementAt(e.path, 0), elementAt(e.path, e.path.length - 1)];
  const [outer, inner] = [section.radius, section.innerRadius ?? 0];
  const area = Math.PI * (outer * outer - inner * inner);
  const inertia = (Math.PI / 4) * (powInt(outer, 4) - powInt(inner, 4));
  const [c0, c1, t0, t1] = [segmentPoint(start, 0), segmentPoint(end, 1), segmentTangent(start, 0), segmentTangent(end, 1)];
  const along = (weight: (point: Vec3, tangent: Vec3) => number): number =>
    e.path.reduce(
      (sum, segment) =>
        sum + integrateUnit((t) => weight(sub3(segmentPoint(segment, t), c0), segmentTangent(segment, t)) * speed(segment, t)),
      0,
    );
  const length = along(() => 1);
  const last = sub3(c1, c0);
  const first = ([0, 1, 2] as const).map((i) => area * along((c) => c[i]) - inertia * (t1[i] - t0[i])) as unknown as Vec3;
  const second = (i: 0 | 1 | 2, j: 0 | 1 | 2): number =>
    area * along((c) => c[i] * c[j]) +
    inertia * ((i === j ? length : 0) + along((_, tangent) => tangent[i] * tangent[j]) - (last[i] * t1[j] + t1[i] * last[j]));
  const solid = centred(area * length, first, [second(0, 0), second(1, 1), second(2, 2), second(0, 1), second(0, 2), second(1, 2)]);
  return solid === null ? null : { ...solid, centroid: add3(solid.centroid, c0) };
}

/** The local solid of a kind integrated here; null otherwise. */
function localSolid(e: Entity): { readonly solid: LocalSolid | null; readonly exact: boolean } {
  switch (e.kind) {
    case 'cone':
      return { solid: cone(e), exact: true };
    case 'torus':
      return e.tubeRadius > e.ringRadius ? spindleTorus(e) : { solid: torus(e), exact: true };
    case 'extrusion':
      return { solid: e.profile.length < 3 ? null : prism(e), exact: true };
    case 'revolution':
      return e.profile.length < 3 ? { solid: null, exact: true } : revolution(e);
    case 'sweep':
      return { solid: roundSweep(e), exact: true };
    default:
      return { solid: null, exact: true };
  }
}

/** R S Rᵀ of a symmetric tensor [xx, yy, zz, xy, xz, yz]. */
function rotated([xx, yy, zz, xy, xz, yz]: LocalSolid['second'], rotation: Vec3): LocalSolid['second'] {
  const m = matFromEulerXYZ(rotation);
  const s = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
  const at = (i: number, j: number): number => {
    let sum = 0;
    for (let a = 0; a < 3; a++)
      for (let b = 0; b < 3; b++) sum += elementAt(m, 3 * i + a) * elementAt(s, 3 * a + b) * elementAt(m, 3 * j + b);
    return sum;
  };
  return [at(0, 0), at(1, 1), at(2, 2), at(0, 1), at(0, 2), at(1, 2)];
}

/** Mass properties of a cone, torus, extrusion, revolution or constant round sweep in its world pose; null for every other kind and for an empty solid. */
export function closedFormMass(e: Entity, density: number): ClosedFormMass | null {
  const { solid, exact } = localSolid(e);
  if (solid === null) return null;
  const [xx, yy, zz, xy, xz, yz] = rotated(solid.second, e.rotation);
  return {
    exact,
    properties: {
      mass: solid.volume * density,
      volume: solid.volume,
      centerOfMass: applyEulerXYZ(add3(solid.centroid, e.position), e.position, e.rotation),
      // [Ixx, Iyy, Izz, Ixy, Ixz, Iyz], products as -∫xy dm
      inertia: [density * (yy + zz), density * (xx + zz), density * (xx + yy), -density * xy, -density * xz, -density * yz],
    },
  };
}
