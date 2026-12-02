/**
 * Isoparametric 2D elements (CPS3 / CPS4 / CPS6 / CPS8 plane stress and CPE3 / CPE4 / CPE6 / CPE8 plane strain, Abaqus / CalculiX node order): shape
 * functions and quadrature for the domain integrals. A CPE element has the shape functions of the CPS element of the same number; the type name only carries the state.
 */

export type PlaneElementType = 'CPS3' | 'CPS4' | 'CPS6' | 'CPS8';
export type PlaneState = 'plane_stress' | 'plane_strain';

const PLANE_ELEMENT_TYPES: readonly PlaneElementType[] = ['CPS3', 'CPS4', 'CPS6', 'CPS8'];

/** Shape (CPS family name) and state of a mesh block type (CPS* = plane stress, CPE* = plane strain), or null for any other element type. */
export function planeBlockOf(type: string): { readonly shape: PlaneElementType; readonly state: PlaneState } | null {
  const family = type.slice(0, 3);
  const shape = PLANE_ELEMENT_TYPES.find((known) => known.slice(3) === type.slice(3));
  if (shape === undefined || (family !== 'CPS' && family !== 'CPE')) return null;
  return { shape, state: family === 'CPE' ? 'plane_strain' : 'plane_stress' };
}

/** Nodes per element (corner nodes first). */
const NODE_COUNT: Readonly<Record<PlaneElementType, number>> = { CPS3: 3, CPS4: 4, CPS6: 6, CPS8: 8 };

/** Corner nodes of each type (the first entries of its node list). */
export const CORNER_COUNT: Readonly<Record<PlaneElementType, number>> = { CPS3: 3, CPS4: 4, CPS6: 3, CPS8: 4 };

export interface Shape {
  readonly n: readonly number[];
  readonly dxi: readonly number[];
  readonly deta: readonly number[];
}

const QUAD_NODES: readonly (readonly [number, number])[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function triangleShape(type: 'CPS3' | 'CPS6', xi: number, eta: number): Shape {
  const l1 = 1 - xi - eta;
  if (type === 'CPS3') return { n: [l1, xi, eta], dxi: [-1, 1, 0], deta: [-1, 0, 1] };
  return {
    n: [l1 * (2 * l1 - 1), xi * (2 * xi - 1), eta * (2 * eta - 1), 4 * l1 * xi, 4 * xi * eta, 4 * eta * l1],
    dxi: [1 - 4 * l1, 4 * xi - 1, 0, 4 * (l1 - xi), 4 * eta, -4 * eta],
    deta: [1 - 4 * l1, 0, 4 * eta - 1, -4 * xi, 4 * xi, 4 * (l1 - eta)],
  };
}

function quadShape(type: 'CPS4' | 'CPS8', xi: number, eta: number): Shape {
  const count = NODE_COUNT[type];
  const n: number[] = [];
  const dxi: number[] = [];
  const deta: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const [xs = 0, es = 0] = QUAD_NODES[i] ?? [];
    const a = xi * xs;
    const b = eta * es;
    if (type === 'CPS4' || i < 4) {
      const corner = type === 'CPS4';
      n.push(corner ? 0.25 * (1 + a) * (1 + b) : 0.25 * (1 + a) * (1 + b) * (a + b - 1));
      dxi.push(corner ? 0.25 * xs * (1 + b) : 0.25 * xs * (1 + b) * (2 * a + b));
      deta.push(corner ? 0.25 * es * (1 + a) : 0.25 * es * (1 + a) * (a + 2 * b));
    } else if (xs === 0) {
      n.push(0.5 * (1 - xi * xi) * (1 + b));
      dxi.push(-xi * (1 + b));
      deta.push(0.5 * es * (1 - xi * xi));
    } else {
      n.push(0.5 * (1 + a) * (1 - eta * eta));
      dxi.push(0.5 * xs * (1 - eta * eta));
      deta.push(-eta * (1 + a));
    }
  }
  return { n, dxi, deta };
}

/** Indices of the element nodes in boundary order (corner, mid-side, corner, ...). */
export const OUTLINE_ORDER: Readonly<Record<PlaneElementType, readonly number[]>> = {
  CPS3: [0, 1, 2],
  CPS4: [0, 1, 2, 3],
  CPS6: [0, 3, 1, 4, 2, 5],
  CPS8: [0, 4, 1, 5, 2, 6, 3, 7],
};

export const shapeOf = (type: PlaneElementType, xi: number, eta: number): Shape =>
  type === 'CPS3' || type === 'CPS6' ? triangleShape(type, xi, eta) : quadShape(type, xi, eta);

export interface GaussPoint {
  readonly xi: number;
  readonly eta: number;
  readonly weight: number;
}

const S = Math.sqrt(0.6);
const G3: readonly (readonly [number, number])[] = [
  [-S, 5 / 9],
  [0, 8 / 9],
  [S, 5 / 9],
];
const G2 = 1 / Math.sqrt(3);

function tensorRule(points: readonly (readonly [number, number])[]): readonly GaussPoint[] {
  return points.flatMap(([xi, wx]) => points.map(([eta, wy]): GaussPoint => ({ xi, eta, weight: wx * wy })));
}

const A1 = 0.445948490915965;
const B1 = 0.091576213509771;
const W1 = 0.223381589678011 / 2;
const W2 = 0.109951743655322 / 2;

const RULES: Readonly<Record<PlaneElementType, readonly GaussPoint[]>> = {
  CPS3: [
    { xi: 1 / 6, eta: 1 / 6, weight: 1 / 6 },
    { xi: 2 / 3, eta: 1 / 6, weight: 1 / 6 },
    { xi: 1 / 6, eta: 2 / 3, weight: 1 / 6 },
  ],
  CPS4: tensorRule([
    [-G2, 1],
    [G2, 1],
  ]),
  CPS6: [
    { xi: A1, eta: A1, weight: W1 },
    { xi: 1 - 2 * A1, eta: A1, weight: W1 },
    { xi: A1, eta: 1 - 2 * A1, weight: W1 },
    { xi: B1, eta: B1, weight: W2 },
    { xi: 1 - 2 * B1, eta: B1, weight: W2 },
    { xi: B1, eta: 1 - 2 * B1, weight: W2 },
  ],
  CPS8: tensorRule(G3),
};

/** Quadrature of the element: exact for the degree-2 (CPS3, CPS4), degree-4 (CPS6) and 3 x 3 tensor (CPS8) integrands of an undistorted element. */
export const gaussPointsOf = (type: PlaneElementType): readonly GaussPoint[] => RULES[type];
