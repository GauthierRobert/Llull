/**
 * Closed forms of the anchor bolt check (S3P-EQP-06): demand per bolt from the bolt pattern about its centroid, steel and concrete capacities after ACI 318M-14 chapter 17
 * (cast-in headed bolts, factored loads), base plate bearing area and cantilever thickness after ACI 318-19 22.8.3 / AISC Design Guide 1. The clauses are sources G3..G5 of
 * docs/plant/12-smart3d-parity/validation/sources.md: grade B (recalled, the licensed text is not held), every answer is flagged unverified and review required. Units: mm, N, MPa.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { pow } from '@lib/pow';

export const ANCHOR_SOURCE =
  'ACI 318M-14 chapter 17: Nsa = Ase futa with futa <= min(1.9 fya, 860 MPa) (17.4.1.2, phi 0.75); Nb = kc sqrt(fc) hef^1.5, kc 10 cast-in (17.4.2.2.1); group Ncbg = ANc / ANco psi_ed,N Nb, ANco = 9 hef^2, ANc = the area the overlapping cones cover, clipped to the concrete, bolts 3 hef or more apart are separate groups (17.2.1.1, 17.4.2.1, 17.4.2.5, phi 0.70 condition B, cracked); ' +
  'Npn = 8 Abrg fc (17.4.3.4); side-face blowout Nsb = 13 ca1 sqrt(Abrg) sqrt(fc) when hef > 2.5 ca1, x (1 + ca2 / ca1) / 4 for ca2 < 3 ca1, group x (1 + s / 6 ca1) (17.4.4.1, 17.4.4.2); Vsa = 0.6 Ase futa, x 0.80 on a grout pad (17.5.1.2b, 17.5.1.3, phi 0.65); ' +
  'Vb = min(0.6 (le / da)^0.2 sqrt(da) sqrt(fc) c1^1.5, 3.7 sqrt(fc) c1^1.5) (17.5.2.2), AVc / AVco with AVco = 4.5 c1^2, psi_ed,V (17.5.2.1, 17.5.2.6, phi 0.70); pry-out Vcp = kcp Ncbg per group, kcp 1 (hef < 65 mm) or 2 (17.5.3); ' +
  'interaction 1.2 (17.6.3); ISO 898-1 stress area As = pi / 4 (d - 0.9382 p)^2; bearing phi 0.65 x 0.85 fc (ACI 318-19 22.8.3.2), plate thickness t = l sqrt(2 fp / (0.9 Fy)) (AISC DG1 3rd ed. 3.1.2). Sources G3, G4, G5 of docs/plant/12-smart3d-parity/validation/sources.md: grade B, unverified';

/** ISO 261 coarse thread pitch of the common bolt diameters, mm. */
const COARSE_PITCH: ReadonlyMap<number, number> = new Map([
  [10, 1.5],
  [12, 1.75],
  [16, 2],
  [20, 2.5],
  [24, 3],
  [30, 3.5],
  [36, 4],
  [42, 4.5],
  [48, 5],
  [56, 5.5],
  [64, 6],
]);

/** Tensile stress area of the thread, mm2: the ISO 898-1 form; null when the pitch is neither given nor the coarse one of a standard diameter. */
export function stressAreaMm2(diameterMm: number, pitchMm: number | undefined): number | null {
  const pitch = pitchMm ?? COARSE_PITCH.get(diameterMm);
  return pitch === undefined ? null : (Math.PI / 4) * (diameterMm - 0.9382 * pitch) ** 2;
}

export interface BoltDemand {
  readonly x: number;
  readonly y: number;
  readonly tensionN: number;
  readonly shearN: number;
}

/** The four senses of the overturning moments: tension appears on either side of each axis, each combination is a load state of its own (17.3: no merging of senses). */
export const MOMENT_SENSES: ReadonlyArray<readonly [1 | -1, 1 | -1]> = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/**
 * Tension and shear per bolt for one sense of the moments: elastic pattern about the CENTROID (cx, cy) of the bolts. The net vertical force N = uplift - weightN acts at the
 * equipment origin: shared equally plus its eccentricity moment N (px - cx), N (py - cy) about the centroid; the user's moments |Mx|, |My| act in the senses given;
 * the horizontal force is shared equally.
 * @invariant tension never below 0; friction under the plate is not credited
 */
export function boltDemands(
  bolts: ReadonlyArray<readonly [number, number]>,
  loads: { weightN: number; upliftN: number; horizontalN: number; momentXNmm: number; momentYNmm: number },
  sense: readonly [1 | -1, 1 | -1] = [1, 1],
): BoltDemand[] {
  const n = bolts.length;
  const [cx, cy] = [bolts.reduce((sum, bolt) => sum + bolt[0], 0) / n, bolts.reduce((sum, bolt) => sum + bolt[1], 0) / n];
  const sumX2 = bolts.reduce((sum, bolt) => sum + (bolt[0] - cx) * (bolt[0] - cx), 0);
  const sumY2 = bolts.reduce((sum, bolt) => sum + (bolt[1] - cy) * (bolt[1] - cy), 0);
  const net = loads.upliftN - loads.weightN;
  const momentX = sense[0] * Math.abs(loads.momentXNmm) + net * (0 - cy);
  const momentY = sense[1] * Math.abs(loads.momentYNmm) + net * (0 - cx);
  return bolts.map(([x, y]) => ({
    x,
    y,
    tensionN: Math.max(0, net / n + (sumY2 > 1e-9 ? (momentX * (y - cy)) / sumY2 : 0) + (sumX2 > 1e-9 ? (momentY * (x - cx)) / sumX2 : 0)),
    shearN: loads.horizontalN / n,
  }));
}

export type Point = readonly [number, number];

/** Area of a simple polygon, mm2. */
export const polygonArea = (points: readonly Point[]): number =>
  Math.abs(
    points.reduce(
      (sum, point, k) =>
        sum + point[0] * (points[(k + 1) % points.length] as Point)[1] - (points[(k + 1) % points.length] as Point)[0] * point[1],
      0,
    ),
  ) / 2;

/** `subject` clipped to the convex counter-clockwise `clip` polygon (Sutherland-Hodgman). */
export function clipToConvex(subject: readonly Point[], clip: readonly Point[]): Point[] {
  let output: Point[] = [...subject];
  for (let k = 0; k < clip.length && output.length > 0; k++) {
    const [a, b] = [clip[k] as Point, clip[(k + 1) % clip.length] as Point];
    const side = (p: Point): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const input = output;
    output = [];
    input.forEach((current, index) => {
      const previous = input[(index + input.length - 1) % input.length] as Point;
      const [sc, sp] = [side(current), side(previous)];
      if (sc >= 0) {
        if (sp < 0) output.push(cross(previous, current, sp, sc));
        output.push(current);
      } else if (sp >= 0) output.push(cross(previous, current, sp, sc));
    });
  }
  return output;
}

const cross = (p: Point, q: Point, sp: number, sc: number): Point => {
  const t = sp / (sp - sc);
  return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
};

interface EdgeDistance {
  readonly distance: number;
  readonly direction: Point;
}

/** Distance from `point` to every edge of the convex counter-clockwise `outline` (negative outside) with the unit direction of the edge, mm. */
export function edgeDistances(point: Point, outline: readonly Point[]): EdgeDistance[] {
  return outline.map((a, k) => {
    const b = outline[(k + 1) % outline.length] as Point;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {
      distance: ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])) / length,
      direction: [(b[0] - a[0]) / length, (b[1] - a[1]) / length],
    };
  });
}

/** Distance from `point` to the nearest edge of the outline (negative outside), mm. */
export const edgeDistance = (point: Point, outline: readonly Point[]): number =>
  minOf(edgeDistances(point, outline).map((edge) => edge.distance));

/** ca2: the nearest edge that is not parallel to the edge at index `edge` of `distances`, mm (Infinity when every edge is parallel to it). */
function perpendicularDistance(distances: readonly EdgeDistance[], edge: number): number {
  const reference = (distances[edge] as EdgeDistance).direction;
  const others = distances.filter(
    (candidate) => Math.abs(candidate.direction[0] * reference[1] - candidate.direction[1] * reference[0]) > 1e-6,
  );
  return others.length === 0 ? Infinity : minOf(others.map((candidate) => candidate.distance));
}

/** The nearest edge distance ca1 of `point` and the distance ca2 to the nearest edge that is not parallel to it, mm. */
export function edgePair(point: Point, outline: readonly Point[]): { ca1: number; ca2: number } {
  const distances = edgeDistances(point, outline);
  const ca1 = minOf(distances.map((edge) => edge.distance));
  return {
    ca1,
    ca2: perpendicularDistance(
      distances,
      distances.findIndex((edge) => edge.distance === ca1),
    ),
  };
}

/** Basic concrete breakout strength of one cast-in anchor in tension, N (kc 10, lambda 1). */
export const basicBreakoutN = (fcMpa: number, embedmentMm: number): number => 10 * Math.sqrt(fcMpa) * pow(embedmentMm, 1.5);

/** Area of the union of the squares of half side `reach` around `bolts`, clipped to the convex concrete `outline`, mm2. */
function coneArea(bolts: readonly Point[], reach: number, outline: readonly Point[]): number {
  const levels = [...new Set(bolts.flatMap((bolt) => [bolt[1] - reach, bolt[1] + reach]))].sort((a, b) => a - b);
  let area = 0;
  for (let k = 0; k + 1 < levels.length; k++) {
    const [y0, y1] = [levels[k] as number, levels[k + 1] as number];
    const middle = (y0 + y1) / 2;
    const starts = bolts
      .filter((bolt) => Math.abs(bolt[1] - middle) < reach)
      .map((bolt) => bolt[0] - reach)
      .sort((a, b) => a - b);
    const spans: Array<[number, number]> = [];
    for (const start of starts) {
      const last = spans[spans.length - 1];
      if (last !== undefined && start <= last[1]) last[1] = start + 2 * reach;
      else spans.push([start, start + 2 * reach]);
    }
    for (const [x0, x1] of spans)
      area += polygonArea(
        clipToConvex(
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
          ],
          outline,
        ),
      );
  }
  return area;
}

export interface BreakoutGroup {
  /** Indices of the bolts of the group. */
  readonly bolts: readonly number[];
  readonly strengthN: number;
}

/**
 * Concrete breakout strength per group of anchors (17.2.1.1: anchors act together only while their cones overlap, spacing below 3 hef in both directions of the plan axes; farther bolts are
 * groups of their own). ANc of a group (17.4.2.1) is the area its cones really cover (squares 1.5 hef each way, concrete between cones that do not meet is not counted), clipped to the concrete
 * outline, over 9 hef^2, times psi_ed,N = 0.7 + 0.3 ca,min / (1.5 hef) (17.4.2.5, at most 1) of that group and Nb.
 */
export function breakoutGroups(bolts: readonly Point[], embedmentMm: number, outline: readonly Point[], fcMpa: number): BreakoutGroup[] {
  const reach = 1.5 * embedmentMm;
  const left = new Set(bolts.map((_bolt, index) => index));
  const groups: BreakoutGroup[] = [];
  for (const seed of left) {
    left.delete(seed);
    const members = [seed];
    for (const member of members) {
      const from = bolts[member] as Point;
      for (const other of left) {
        const to = bolts[other] as Point;
        if (Math.abs(to[0] - from[0]) >= 2 * reach || Math.abs(to[1] - from[1]) >= 2 * reach) continue;
        left.delete(other);
        members.push(other);
      }
    }
    const points = members.map((member) => bolts[member] as Point);
    const psiEdge = Math.min(1, 0.7 + (0.3 * minOf(points.map((point) => edgeDistance(point, outline)))) / reach);
    const ratio = coneArea(points, reach, outline) / (9 * embedmentMm * embedmentMm);
    groups.push({ bolts: members, strengthN: ratio * psiEdge * basicBreakoutN(fcMpa, embedmentMm) });
  }
  return groups;
}

/** Breakout strength of all the bolts together: the sum over their groups. `kcp` x this is their pry-out strength (17.5.3). */
export const groupBreakoutN = (bolts: readonly Point[], embedmentMm: number, outline: readonly Point[], fcMpa: number): number =>
  breakoutGroups(bolts, embedmentMm, outline, fcMpa).reduce((sum, group) => sum + group.strengthN, 0);

/** Highest demand / design strength over the breakout groups; `demandN` is the demand of one bolt, `factor` turns the nominal strength into the design one. */
export const breakoutUtilisation = (groups: readonly BreakoutGroup[], factor: number, demandN: (bolt: number) => number): number =>
  groups.reduce(
    (worst, group) => Math.max(worst, group.bolts.reduce((sum, bolt) => sum + demandN(bolt), 0) / (factor * group.strengthN)),
    0,
  );

/** Pry-out factor kcp (17.5.3). */
export const pryoutFactor = (embedmentMm: number): number => (embedmentMm < 65 ? 1 : 2);

/**
 * Side-face blowout of the tensioned bolts (17.4.4): per bolt the nearest edge ca1 (every edge at that distance counts), Nsb = 13 ca1 sqrt(Abrg) sqrt(fc) when hef > 2.5 ca1,
 * times (1 + ca2 / ca1) / 4 when the perpendicular edge is nearer than 3 ca1 (17.4.4.1); bolts along one edge closer than 6 ca1 act as a group, Nsbg = (1 + s / (6 ca1)) Nsb against
 * the sum of their tensions (17.4.4.2). phi 0.70. Returns the worst utilisation and the strength per bolt of the governing group; utilisation 0 when no bolt is near an edge.
 */
export function sideFaceCheck(
  bolts: ReadonlyArray<{ readonly x: number; readonly y: number; readonly tensionN: number }>,
  outline: readonly Point[],
  embedmentMm: number,
  headAreaMm2: number,
  fcMpa: number,
): { utilisation: number; capacityPerBoltN: number | null } {
  const groups = new Map<string, { ca1: number; corner: number; tension: number; peak: number; along: number[]; count: number }>();
  for (const bolt of bolts) {
    const distances = edgeDistances([bolt.x, bolt.y], outline);
    const nearest = minOf(distances.map((edge) => edge.distance));
    distances.forEach((edge, index) => {
      if (edge.distance > nearest + 1e-6 || !(embedmentMm > 2.5 * edge.distance)) return;
      const ca2 = perpendicularDistance(distances, index);
      const corner = ca2 < 3 * edge.distance ? (1 + ca2 / edge.distance) / 4 : 1;
      const key = `${index}:${Math.round(edge.distance * 1e3)}`;
      const along = bolt.x * edge.direction[0] + bolt.y * edge.direction[1];
      const group = groups.get(key) ?? { ca1: edge.distance, corner: 1, tension: 0, peak: 0, along: [], count: 0 };
      groups.set(key, {
        ca1: edge.distance,
        corner: Math.min(group.corner, corner),
        tension: group.tension + bolt.tensionN,
        peak: Math.max(group.peak, bolt.tensionN),
        along: [...group.along, along],
        count: group.count + 1,
      });
    });
  }
  let worst = { utilisation: 0, capacityPerBoltN: null as number | null };
  for (const group of groups.values()) {
    const nsb = 13 * group.ca1 * Math.sqrt(headAreaMm2) * Math.sqrt(fcMpa) * group.corner;
    const spacing = maxOf(group.along) - minOf(group.along);
    const factor = group.count > 1 && spacing < 6 * group.ca1 ? 1 + spacing / (6 * group.ca1) : 1;
    const capacity = 0.7 * nsb * (group.count > 1 && spacing < 6 * group.ca1 ? factor : 1);
    const utilisation = group.count > 1 && spacing < 6 * group.ca1 ? group.tension / capacity : group.peak / (0.7 * nsb);
    if (utilisation >= worst.utilisation)
      worst = { utilisation, capacityPerBoltN: group.count > 1 && spacing < 6 * group.ca1 ? capacity / group.count : 0.7 * nsb };
  }
  return worst;
}

/**
 * Concrete breakout strength of one anchor in shear toward an edge at c1 (17.5.2): Vb is the smaller of the two forms (le = min(hef, 8 da)); times AVc / AVco with
 * AVco = 4.5 c1^2 and AVc = (min(ca2, 1.5 c1) + 1.5 c1) min(1.5 c1, ha), and psi_ed,V = 0.7 + 0.3 ca2 / (1.5 c1) when ca2 < 1.5 c1 (17.5.2.6). ca2 is the perpendicular edge distance.
 */
export function shearBreakoutN(
  diameterMm: number,
  embedmentMm: number,
  edgeMm: number,
  perpendicularMm: number,
  fcMpa: number,
  thicknessMm: number,
): number {
  const le = Math.min(embedmentMm, 8 * diameterMm);
  const vb = Math.min(
    0.6 * pow(le / diameterMm, 0.2) * Math.sqrt(diameterMm) * Math.sqrt(fcMpa) * pow(edgeMm, 1.5),
    3.7 * Math.sqrt(fcMpa) * pow(edgeMm, 1.5),
  );
  const reach = 1.5 * edgeMm;
  const area = ((Math.min(perpendicularMm, reach) + reach) * Math.min(reach, thicknessMm)) / (4.5 * edgeMm * edgeMm);
  const psi = perpendicularMm >= reach ? 1 : 0.7 + (0.3 * perpendicularMm) / reach;
  return vb * area * psi;
}

/** Ultimate strength used for steel capacities: futa <= min(1.9 fya, 860 MPa) (17.4.1.2); the 1.9 fya cap needs the yield strength. */
export const steelStrengthMpa = (ultimateMpa: number, yieldMpa: number | undefined): number =>
  Math.min(ultimateMpa, 860, yieldMpa === undefined ? Infinity : 1.9 * yieldMpa);

/** Base plate under one support: bearing area from the concrete, then the cantilever thickness. Sizes round up to 10 mm. */
export function basePlateOf(
  loadN: number,
  supportMm: number,
  fcMpa: number,
  yieldMpa: number,
): { sideMm: number; thicknessMm: number; bearingMpa: number } {
  const required = loadN / (0.65 * 0.85 * fcMpa);
  const side = Math.max(Math.ceil(Math.sqrt(required) / 10) * 10, Math.ceil((supportMm + 50) / 10) * 10);
  const bearing = loadN / (side * side);
  const cantilever = Math.max((side - 0.95 * supportMm) / 2, (side - 0.8 * supportMm) / 2);
  const thickness = Math.ceil(cantilever * Math.sqrt((2 * bearing) / (0.9 * yieldMpa)) * 10) / 10;
  return { sideMm: side, thicknessMm: thickness, bearingMpa: bearing };
}
