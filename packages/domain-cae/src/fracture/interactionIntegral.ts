/**
 * Interaction integral (equivalent domain integral, TR-FRC-20) of a 2D linear-elastic FE solution: K_I, K_II and J per ring around a crack tip.
 * Pure numerics on nodal positions and displacements; strains and stresses are recomputed at the Gauss points from the nodal displacements.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { CORNER_COUNT, gaussPointsOf, OUTLINE_ORDER, shapeOf, type PlaneElementType } from './planeElements';
import { expansionAt, type PlaneThermal } from './thermalExpansion';
import { orthotropicAux, orthotropicHooke, orthotropicK, orthotropicRelease, type OrthotropicPlane } from './orthotropicPlane';
import { auxField, effectiveModulus, hooke, type AuxField, type Material2D } from './williams';

export interface PlaneElement {
  readonly type: PlaneElementType;
  /** Node ids, corner nodes first. */
  readonly nodes: readonly number[];
  /** Material group (e.g. the material id): a ring domain must lie in one group. */
  readonly group?: string;
  /** Plane-stress thickness of the part: a ring domain must lie in one thickness. */
  readonly thickness?: number | undefined;
}

export interface PlaneModel {
  readonly coords: ReadonlyMap<number, readonly [number, number]>;
  readonly displacement: ReadonlyMap<number, readonly [number, number]>;
  readonly elements: readonly PlaneElement[];
  /** Temperature field and secant CTE (T-dependent, orthotropic in plane); absent = no thermal strain. */
  readonly thermal?: PlaneThermal;
}

export interface TipSetup {
  readonly tip: readonly [number, number];
  /** Direction of the crack ahead of the tip (x1 axis of the crack frame), radians from +x. */
  readonly angle: number;
  readonly material: Material2D;
  /** Rectilinear-orthotropic stiffness in the crack frame (anisotropic auxiliary fields); absent = the isotropic `material`. Its state must be the material's. */
  readonly orthotropic?: OrthotropicPlane;
}

/** What the integral needs of the stiffness: the Hooke law, the auxiliary fields and the M - K relation; one implementation per material kind. */
interface Constitutive {
  readonly hooke: (e11: number, e22: number, e12: number) => readonly [number, number, number];
  readonly aux: (mode: 'I' | 'II', x: number, y: number) => AuxField;
  /** Stress-like modulus (E' isotropic, 1 / c11 orthotropic): the scale of K. */
  readonly modulus: number;
  /** [K_I, K_II] from the integrals of the unit mode I / II auxiliary fields; `half`: symmetric half-model (K_I doubled, K_II = 0). */
  readonly k: (m1: number, m2: number, half: boolean) => readonly [number, number];
  readonly release: (KI: number, KII: number) => number;
}

/** The isotropic branch (Williams fields, K = E' / 2 M) unless the setup carries an orthotropic stiffness: the branch is chosen by material kind, never by a limit of the other. */
function constitutiveOf(setup: TipSetup): Constitutive {
  const { material, orthotropic } = setup;
  if (orthotropic !== undefined)
    return {
      hooke: (e11, e22, e12) => orthotropicHooke(orthotropic, e11, e22, e12),
      aux: (mode, x, y) => orthotropicAux(orthotropic, mode, x, y),
      modulus: 1 / orthotropic.release.c11,
      k: (m1, m2, half) => orthotropicK(orthotropic, m1, m2, half),
      release: (KI, KII) => orthotropicRelease(orthotropic, KI, KII),
    };
  const modulus = effectiveModulus(material);
  return {
    hooke: (e11, e22, e12) => hooke(material, e11, e22, e12),
    aux: (mode, x, y) => auxField(mode, x, y, material),
    modulus,
    k: (m1, m2, half) => [(modulus / 2) * m1 * (half ? 2 : 1), half ? 0 : (modulus / 2) * m2],
    release: (KI, KII) => (KI * KI + KII * KII) / modulus,
  };
}

/** Energy release rate J of the stress intensity factors under the stiffness of `setup` ((K_I^2 + K_II^2) / E' isotropic, c11 K_I^2 + c12 K_I K_II + c22 K_II^2 orthotropic). */
export const energyRelease = (setup: TipSetup, KI: number, KII: number): number => constitutiveOf(setup).release(KI, KII);

export interface RingResult {
  readonly ring: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly KI: number;
  readonly KII: number;
  /** (K_I^2 + K_II^2) / E' (isotropic) or c11 K_I^2 + c12 K_I K_II + c22 K_II^2 (orthotropic). */
  readonly J: number;
  readonly elements: number;
  /** Material group of the tip elements. */
  readonly group?: string | undefined;
  /** Symmetric half-model: the ring reaches a free edge on the crack line ahead of the tip; K_I is twice the half-domain integral, K_II = 0. */
  readonly half: boolean;
  /** Corner nodes ahead of the tip (not the tip) on the free edges on the crack line reached by q > 0. */
  readonly symmetryNodes: readonly number[];
  /** K scale of the ring: E' max|grad u| sqrt(outer radius) (floor of the spread divisor). */
  readonly scale: number;
}

export interface IntegralFailure {
  readonly code:
    | 'FRC_TIP_NOT_FOUND'
    | 'FRC_NO_CRACK_SEAM'
    | 'FRC_MESH_UNSUPPORTED'
    | 'FRC_RESULTS_MISSING'
    | 'FRC_RING_OUTSIDE_MESH'
    | 'FRC_MULTI_MATERIAL_DOMAIN'
    | 'FRC_THICKNESS_VARIES'
    | 'FRC_THERMAL_IN_DOMAIN';
  readonly message: string;
}

export const isIntegralFailure = (value: readonly RingResult[] | IntegralFailure): value is IntegralFailure => 'code' in value;

type Point = readonly [number, number];
const NODE_TOLERANCE = 1e-9;

interface Frame {
  readonly c: number;
  readonly s: number;
  readonly tip: Point;
}

/** Crack-frame coordinates of a global point. */
const toLocal = (frame: Frame, [x, y]: Point): Point => {
  const [dx, dy] = [x - frame.tip[0], y - frame.tip[1]];
  return [frame.c * dx + frame.s * dy, -frame.s * dx + frame.c * dy];
};

const cornersOf = (element: PlaneElement): readonly number[] => element.nodes.slice(0, CORNER_COUNT[element.type]);

/** All nodes of the element in boundary order (mid-side nodes between their corners), so curved edges are followed. */
const outlineOf = (element: PlaneElement): readonly number[] =>
  OUTLINE_ORDER[element.type].map((index) => element.nodes[index] ?? Number.NaN);

/** True when the straight crack line behind the tip passes through the interior of the (convex) element: the seam is missing. */
function crackCrossesInterior(local: readonly Point[], scale: number): boolean {
  const eps = NODE_TOLERANCE * scale;
  const above = local.some(([, y]) => y > eps);
  const below = local.some(([, y]) => y < -eps);
  if (!above || !below) return false;
  const crossings: number[] = [];
  local.forEach(([x1, y1], index) => {
    const [x2, y2] = local[(index + 1) % local.length] ?? [x1, y1];
    if (Math.abs(y1) <= eps) crossings.push(x1);
    else if ((y1 > eps && y2 < -eps) || (y1 < -eps && y2 > eps)) crossings.push(x1 + ((x2 - x1) * y1) / (y1 - y2));
  });
  return crossings.length > 0 && minOf(crossings) < -eps;
}

/** Records on which side of the crack line (+1 / -1) each element touching a node of that line, behind the tip, lies; true when a node has both. */
function joinedAcrossCrack(model: PlaneModel, frame: Frame, elements: readonly PlaneElement[], scale: number): boolean {
  const eps = NODE_TOLERANCE * scale;
  const sides = new Map<number, Set<number>>();
  for (const element of elements) {
    const corners = cornersOf(element).map((id) => toLocal(frame, model.coords.get(id) ?? frame.tip));
    const mean = corners.reduce((sum, [, y]) => sum + y, 0) / corners.length;
    for (const id of element.nodes) {
      const [x, y] = toLocal(frame, model.coords.get(id) ?? frame.tip);
      if (x < -eps && Math.abs(y) <= eps) sides.set(id, (sides.get(id) ?? new Set<number>()).add(Math.sign(mean)));
    }
  }
  return [...sides.values()].some((found) => found.size > 1);
}

/** Corner-node edges used by exactly one element. */
function boundaryEdges(elements: readonly PlaneElement[]): readonly (readonly [number, number])[] {
  const counts = new Map<string, { edge: readonly [number, number]; count: number }>();
  for (const element of elements) {
    const corners = cornersOf(element);
    corners.forEach((a, index) => {
      const b = corners[(index + 1) % corners.length] ?? a;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const found = counts.get(key);
      if (found === undefined) counts.set(key, { edge: [a, b], count: 1 });
      else found.count += 1;
    });
  }
  return [...counts.values()].filter((entry) => entry.count === 1).map((entry) => entry.edge);
}

interface Reached {
  /** A free edge with q > 0 that is neither a crack face nor on the crack line ahead of the tip. */
  readonly boundary: boolean;
  /** Corner nodes ahead of the tip on free edges on the crack line ahead of the tip with q > 0 (half-model symmetry edge). */
  readonly symmetryNodes: readonly number[];
}

/** Free edges with q > 0: those on the crack line ahead of the tip (a half-model symmetry edge) and any other that is not a crack face. */
function touchesBoundary(
  edges: readonly (readonly [number, number])[],
  frame: Frame,
  model: PlaneModel,
  nodalQ: (id: number) => number,
  size: number,
): Reached {
  const eps = NODE_TOLERANCE * size;
  const local = (id: number): Point => toLocal(frame, model.coords.get(id) ?? frame.tip);
  const symmetry = new Set<number>();
  let boundary = false;
  for (const [a, b] of edges) {
    if (nodalQ(a) === 0 && nodalQ(b) === 0) continue;
    const [pa, pb] = [local(a), local(b)];
    const onLine = Math.abs(pa[1]) <= eps && Math.abs(pb[1]) <= eps;
    if (onLine && (pa[0] > eps || pb[0] > eps)) {
      if (pa[0] > eps) symmetry.add(a);
      if (pb[0] > eps) symmetry.add(b);
    } else if (!(onLine && pa[0] <= eps && pb[0] <= eps)) boundary = true;
  }
  return { boundary, symmetryNodes: [...symmetry] };
}

interface TipContext {
  readonly frame: Frame;
  /** Largest distance of a node of a tip element from the tip: the smallest plateau radius. */
  readonly size: number;
  readonly group: string | undefined;
}

function tipContext(model: PlaneModel, setup: TipSetup): TipContext | IntegralFailure {
  const frame: Frame = { c: Math.cos(setup.angle), s: Math.sin(setup.angle), tip: setup.tip };
  const atTip = new Set<number>();
  for (const [id, point] of model.coords) {
    if (Math.hypot(point[0] - setup.tip[0], point[1] - setup.tip[1]) <= 1e-7 * Math.max(1, Math.abs(setup.tip[0]), Math.abs(setup.tip[1])))
      atTip.add(id);
  }
  if (atTip.size === 0)
    return {
      code: 'FRC_TIP_NOT_FOUND',
      message: `no mesh node at the crack tip (${setup.tip[0]}, ${setup.tip[1]}): the tip must be a node`,
    };
  const radii: number[] = [];
  const groups = new Set<string | undefined>();
  for (const element of model.elements) {
    if (!element.nodes.some((id) => atTip.has(id))) continue;
    groups.add(element.group);
    for (const id of element.nodes) {
      const point = model.coords.get(id);
      if (point !== undefined) radii.push(Math.hypot(point[0] - setup.tip[0], point[1] - setup.tip[1]));
    }
  }
  if (radii.length === 0) return { code: 'FRC_TIP_NOT_FOUND', message: 'the tip node belongs to no 2D element' };
  if (groups.size > 1) return { code: 'FRC_MULTI_MATERIAL_DOMAIN', message: 'the elements at the crack tip belong to different materials' };
  return { frame, size: maxOf(radii), group: [...groups][0] };
}

interface ElementGeometry {
  readonly points: readonly Point[];
  readonly u: readonly Point[];
}

function elementGeometry(model: PlaneModel, element: PlaneElement): ElementGeometry | IntegralFailure {
  const points: Point[] = [];
  const u: Point[] = [];
  for (const id of element.nodes) {
    const point = model.coords.get(id);
    const displacement = model.displacement.get(id);
    if (point === undefined) return { code: 'FRC_MESH_UNSUPPORTED', message: `element node ${id} is not in the mesh` };
    if (displacement === undefined || !Number.isFinite(displacement[0]) || !Number.isFinite(displacement[1]))
      return { code: 'FRC_RESULTS_MISSING', message: `node ${id} has no finite displacement` };
    points.push(point);
    u.push(displacement);
  }
  return { points, u };
}

const interpolate = (n: readonly number[], values: readonly number[]): number =>
  n.reduce((sum, weight, i) => sum + weight * (values[i] ?? 0), 0);

/** Weighted-by-quadrature contribution of one element to I^(1,I) and I^(1,II) for the nodal q values `q`. */
function elementIntegral(
  geometry: ElementGeometry,
  element: PlaneElement,
  q: readonly number[],
  frame: Frame,
  law: Constitutive,
  heat: { readonly model: PlaneThermal; readonly nodal: readonly number[] } | undefined,
  peak: { gradient: number },
): readonly [number, number] | IntegralFailure {
  const sums: [number, number] = [0, 0];
  for (const gauss of gaussPointsOf(element.type)) {
    const shape = shapeOf(element.type, gauss.xi, gauss.eta);
    let [x, y, j11, j12, j21, j22] = [0, 0, 0, 0, 0, 0];
    geometry.points.forEach(([px, py], i) => {
      const [n, dxi, deta] = [shape.n[i] ?? Number.NaN, shape.dxi[i] ?? Number.NaN, shape.deta[i] ?? Number.NaN];
      x += n * px;
      y += n * py;
      j11 += dxi * px;
      j12 += dxi * py;
      j21 += deta * px;
      j22 += deta * py;
    });
    const det = j11 * j22 - j12 * j21;
    if (!(Math.abs(det) > 0) || !Number.isFinite(det))
      return { code: 'FRC_MESH_UNSUPPORTED', message: 'an element of the ring domain is degenerate (zero area)' };
    // global gradients of nodal quantities: [d/dx, d/dy] = J^-1 [d/dxi, d/deta]
    const grad = (values: readonly number[]): Point => {
      let [a, b] = [0, 0];
      values.forEach((v, i) => {
        a += (shape.dxi[i] ?? 0) * v;
        b += (shape.deta[i] ?? 0) * v;
      });
      return [(j22 * a - j12 * b) / det, (-j21 * a + j11 * b) / det];
    };
    const [dux, duy] = [grad(geometry.u.map((v) => v[0])), grad(geometry.u.map((v) => v[1]))];
    const gradQ = grad(q);
    // rotate to the crack frame: G' = R G R^T with R = [[c, s], [-s, c]]
    const { c, s } = frame;
    const [g11, g12, g21, g22] = [dux[0], dux[1], duy[0], duy[1]];
    const l11 = c * (c * g11 + s * g12) + s * (c * g21 + s * g22);
    const l12 = c * (-s * g11 + c * g12) + s * (-s * g21 + c * g22);
    const l21 = -s * (c * g11 + s * g12) + c * (c * g21 + s * g22);
    const l22 = -s * (-s * g11 + c * g12) + c * (-s * g21 + c * g22);
    const dq1 = c * gradQ[0] + s * gradQ[1];
    const dq2 = -s * gradQ[0] + c * gradQ[1];
    peak.gradient = Math.max(peak.gradient, Math.abs(l11), Math.abs(l12), Math.abs(l21), Math.abs(l22));
    const expansion =
      heat === undefined ? undefined : expansionAt(heat.model, interpolate(shape.n, heat.nodal), Math.atan2(frame.s, frame.c));
    const [e11, e22, e12] = expansion?.strain ?? [0, 0, 0];
    const [s11, s22, s12] = law.hooke(l11 - e11, l22 - e22, 0.5 * (l12 + l21) - e12);
    const local = toLocal(frame, [x, y]);
    const heatGrad = heat === undefined ? undefined : grad(heat.nodal);
    const qHere = interpolate(shape.n, q);
    const weight = gauss.weight * Math.abs(det);
    (['I', 'II'] as const).forEach((mode, index) => {
      const aux = law.aux(mode, local[0], local[1]);
      const energy = s11 * aux.strain[0] + s22 * aux.strain[1] + 2 * s12 * aux.strain[2];
      const term1 = s11 * aux.du1 + s12 * aux.du2 + aux.stress[0] * l11 + aux.stress[2] * l21 - energy;
      const term2 = s12 * aux.du1 + s22 * aux.du2 + aux.stress[2] * l11 + aux.stress[1] * l21;
      // domain term of the thermal strain: sigma^aux_ij d(eps_th_ij)/dx1 q, d/dx1 = (d eps_th / dT) dT/dx1 (Shih, Moran & Nakamura 1986)
      const thermalTerm =
        heatGrad === undefined || expansion === undefined
          ? 0
          : (aux.stress[0] * expansion.rate[0] + aux.stress[1] * expansion.rate[1] + 2 * aux.stress[2] * expansion.rate[2]) *
            (c * heatGrad[0] + s * heatGrad[1]) *
            qHere;
      sums[index] = (sums[index] ?? 0) + weight * (term1 * dq1 + term2 * dq2 + thermalTerm);
    });
  }
  return sums;
}

/**
 * Material group of the elements at the tip node.
 * @failure tip not a node / in no element -> FRC_TIP_NOT_FOUND; tip elements of different groups -> FRC_MULTI_MATERIAL_DOMAIN
 */
export function tipGroupOf(model: PlaneModel, tip: Point): { readonly group: string | undefined } | IntegralFailure {
  const context = tipContext(model, { tip, angle: 0, material: { E: 1, nu: 0, state: 'plane_stress' } });
  return 'code' in context ? context : { group: context.group };
}

/**
 * Interaction integral over `rings` nested domains: ring k has q = 1 within radius k d0 of the tip (d0 = largest tip-element node distance),
 * falling linearly to 0 at (k + 2) d0.
 * @invariant thermal strain (model.thermal): in-plane eigenstrain from the secant CTE per material axis (+ nu alpha_3 dT I in plane strain, `outOfPlane`; orthotropic stiffness: + diag(k1, k2) alpha_3 dT rotated, k_i = -a_i3 / a33); a state that disagrees with the thermal model's is refused
 * @invariant plane strain: sigma_33 = nu (sigma_11 + sigma_22) - E alpha_3 dT does no work in the interaction integral (eps_33 = eps_33_aux = 0), so only the in-plane contraction enters
 * @invariant isotropic: K_I = E' / 2 I^(1,I), K_II = E' / 2 I^(1,II); J = (K_I^2 + K_II^2) / E'; units: stress x sqrt(length) of the inputs
 * @invariant orthotropic (setup.orthotropic): same domain integral with the Sih-Paris-Irwin auxiliary fields and the reduced stiffness; [2 c11, c12; c12, 2 c22] [K_I, K_II] = [I^(1,I), I^(1,II)] (Kim & Paulino 2003; Wang, Yau & Corten 1980); J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2; the thermal domain term carries over unchanged (it needs C constant and symmetric, not isotropic)
 *   thermal strain (model.thermal): mechanical strain = total - eps_th(T at the Gauss point) in Hooke plus the domain term sigma^aux_ij (d eps_th_ij / dT) T,1 q (includes d alpha_s / dT); a ring reaching a free edge on the crack line ahead of the tip is a symmetric half-model: K_I = 2 x half, K_II = 0 (the caller checks the edge is a symmetry condition)
 * @failure tip not a node -> FRC_TIP_NOT_FOUND; a ring element crossed by the crack line behind the tip, or ring nodes on that line shared by elements of both sides -> FRC_NO_CRACK_SEAM;
 *   missing node / inverted element / missing displacement -> FRC_MESH_UNSUPPORTED / FRC_RESULTS_MISSING
 */
export function interactionIntegral(model: PlaneModel, setup: TipSetup, rings: number): readonly RingResult[] | IntegralFailure {
  if (model.thermal !== undefined && (model.thermal.outOfPlane !== undefined) !== (setup.material.state === 'plane_strain'))
    return {
      code: 'FRC_THERMAL_IN_DOMAIN',
      message: `the thermal strain of a ${setup.material.state} model needs ${setup.material.state === 'plane_strain' ? 'the out-of-plane CTE (eigenstrain eps_th + nu alpha_3 dT I)' : 'no out-of-plane CTE'}`,
    };
  const context = tipContext(model, setup);
  if ('code' in context) return context;
  const { frame, size } = context;
  const boundary = boundaryEdges(model.elements);
  const law = constitutiveOf(setup);
  const { modulus } = law;
  const results: RingResult[] = [];
  for (let ring = 1; ring <= rings; ring += 1) {
    const [inner, outer] = [ring * size, (ring + 2) * size];
    const nodalQ = (id: number): number => {
      const point = model.coords.get(id);
      if (point === undefined) return 0;
      const r = Math.hypot(point[0] - setup.tip[0], point[1] - setup.tip[1]);
      return r <= inner * (1 + NODE_TOLERANCE) ? 1 : Math.max(0, (outer - r) / (outer - inner));
    };
    const totals: [number, number] = [0, 0];
    const peak = { gradient: 0 };
    const domain: PlaneElement[] = [];
    let count = 0;
    for (const element of model.elements) {
      const q = element.nodes.map(nodalQ);
      if (q.every((value) => value === 0)) continue;
      const geometry = elementGeometry(model, element);
      if ('code' in geometry) return geometry;
      if (
        crackCrossesInterior(
          outlineOf(element).map((id) => toLocal(frame, model.coords.get(id) ?? setup.tip)),
          size,
        )
      )
        return {
          code: 'FRC_NO_CRACK_SEAM',
          message: 'the crack line behind the tip crosses an element of the ring domain: duplicate the crack-face nodes (seam)',
        };
      domain.push(element);
      const { thermal } = model;
      const heat =
        thermal === undefined
          ? undefined
          : { model: thermal, nodal: element.nodes.map((id) => thermal.temperature.get(id) ?? thermal.referenceK) };
      const part = elementIntegral(geometry, element, q, frame, law, heat, peak);
      if ('code' in part) return part;
      totals[0] += part[0];
      totals[1] += part[1];
      count += 1;
    }
    if (new Set(domain.map((element) => element.group)).size > 1)
      return { code: 'FRC_MULTI_MATERIAL_DOMAIN', message: `ring ${ring} spans elements of different materials: reduce rings` };
    if (joinedAcrossCrack(model, frame, domain, size))
      return {
        code: 'FRC_NO_CRACK_SEAM',
        message: 'elements on both sides of the crack line share its nodes behind the tip: duplicate the crack-face nodes (seam)',
      };
    if (new Set(domain.flatMap((element) => (element.thickness === undefined ? [] : [element.thickness]))).size > 1)
      return { code: 'FRC_THICKNESS_VARIES', message: `ring ${ring} spans parts of different thickness: reduce rings` };
    const reached = touchesBoundary(boundary, frame, model, nodalQ, size);
    if (reached.boundary)
      return {
        code: 'FRC_RING_OUTSIDE_MESH',
        message: `ring ${ring} (outer radius ${outer.toPrecision(4)}) reaches the free boundary of the mesh away from the crack faces: reduce rings or enlarge the mesh`,
      };
    const half = reached.symmetryNodes.length > 0;
    const [KI, KII] = law.k(totals[0], totals[1], half);
    results.push({
      ring,
      innerRadius: inner,
      outerRadius: outer,
      KI,
      KII,
      J: law.release(KI, KII),
      elements: count,
      group: context.group,
      half,
      symmetryNodes: reached.symmetryNodes,
      scale: modulus * peak.gradient * Math.sqrt(outer),
    });
  }
  return results;
}
