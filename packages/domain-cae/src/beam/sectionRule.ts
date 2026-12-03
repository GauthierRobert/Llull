/**
 * Quadrature of the section of a CalculiX 2.21 expanded beam element (05 §13.x). B32 expands to a C3D20 whose section is an 8-node serendipity
 * quadrilateral (rect: the rectangle; circ: its 8 nodes on the circle, corners at 45 degrees, so its area is 1.2 % under the circle's, measured) with 3 x 3
 * Gauss points per section; B31 (rect only) to a C3D8I with 2 x 2 points. A rule is the section-plane position (u along the 1-axis, v along the 2-axis,
 * from the beam axis) and the area weight (Gauss weight times the Jacobian of the isoparametric map) of each point.
 */

import type { BeamSection } from '@core/model/analysis';

export interface RulePoint {
  readonly u: number;
  readonly v: number;
  readonly weight: number;
}

const GAUSS3: readonly (readonly [point: number, weight: number])[] = [
  [-Math.sqrt(0.6), 5 / 9],
  [0, 8 / 9],
  [Math.sqrt(0.6), 5 / 9],
];
/** Weights along the beam axis of the Gauss stations of one element (B32: 3, B31: 2). */
export const STATION_WEIGHTS: Readonly<Record<'B31' | 'B32', readonly number[]>> = { B31: [1, 1], B32: [5 / 9, 8 / 9, 5 / 9] };

type Corner = readonly [number, number];

/** Section nodes of the 8-node element: 4 corners then the mid-side nodes between them (the CalculiX order). */
function sectionNodes(section: BeamSection): readonly Corner[] | null {
  if (section.kind === 'rect') {
    const [hu, hv] = [section.width / 2, section.height / 2];
    return [
      [-hu, hv],
      [-hu, -hv],
      [hu, -hv],
      [hu, hv],
      [-hu, 0],
      [0, -hv],
      [hu, 0],
      [0, hv],
    ];
  }
  if (section.kind === 'circ') {
    const r = section.diameter / 2;
    const q = r * Math.SQRT1_2;
    return [
      [-q, q],
      [-q, -q],
      [q, -q],
      [q, q],
      [-r, 0],
      [0, -r],
      [r, 0],
      [0, r],
    ];
  }
  return null;
}

const CORNERS: readonly Corner[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];
const MIDS: readonly Corner[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

/** Shape functions of the 8-node serendipity quadrilateral and their derivatives in (xi, eta) at one point. */
function shape8(xi: number, eta: number): { readonly n: number[]; readonly dxi: number[]; readonly deta: number[] } {
  const n: number[] = [];
  const dxi: number[] = [];
  const deta: number[] = [];
  for (const [a, b] of CORNERS) {
    n.push(0.25 * (1 + a * xi) * (1 + b * eta) * (a * xi + b * eta - 1));
    dxi.push(0.25 * a * (1 + b * eta) * (2 * a * xi + b * eta));
    deta.push(0.25 * b * (1 + a * xi) * (a * xi + 2 * b * eta));
  }
  for (const [a, b] of MIDS) {
    if (a === 0) {
      n.push(0.5 * (1 - xi * xi) * (1 + b * eta));
      dxi.push(-xi * (1 + b * eta));
      deta.push(0.5 * (1 - xi * xi) * b);
    } else {
      n.push(0.5 * (1 + a * xi) * (1 - eta * eta));
      dxi.push(0.5 * a * (1 - eta * eta));
      deta.push(-eta * (1 + a * xi));
    }
  }
  return { n, dxi, deta };
}

const sumOver = (weights: readonly number[], nodes: readonly Corner[], axis: 0 | 1): number =>
  weights.reduce((sum, weight, index) => sum + weight * (nodes[index]?.[axis] ?? 0), 0);

/**
 * The 9 Gauss points of a B32 section (rect or circ), or the 4 of a B31 rect section; null when CalculiX's expansion of the kind is no section field
 * (a pipe: B32R, measured) or the kind has no such element (circ with B31).
 */
export function sectionRule(section: BeamSection, type: 'B31' | 'B32'): readonly RulePoint[] | null {
  const nodes = sectionNodes(section);
  if (nodes === null) return null;
  if (type === 'B31') {
    if (section.kind !== 'rect') return null;
    const g = Math.sqrt(1 / 3);
    const weight = (section.width / 2) * (section.height / 2);
    return [-1, 1].flatMap((a) => [-1, 1].map((b) => ({ u: a * g * (section.width / 2), v: b * g * (section.height / 2), weight })));
  }
  return GAUSS3.flatMap(([xi, wxi]) =>
    GAUSS3.map(([eta, weta]) => {
      const { n, dxi, deta } = shape8(xi, eta);
      const jacobian = sumOver(dxi, nodes, 0) * sumOver(deta, nodes, 1) - sumOver(dxi, nodes, 1) * sumOver(deta, nodes, 0);
      return { u: sumOver(n, nodes, 0), v: sumOver(n, nodes, 1), weight: wxi * weta * Math.abs(jacobian) };
    }),
  );
}
