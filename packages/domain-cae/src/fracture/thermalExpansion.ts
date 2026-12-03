/** Thermal strain of a plane model at a temperature (pure numerics): secant CTE tables per material axis, rotated into the crack frame. */

/** Secant CTE alpha_s(T) about the reference: rows ascending in temperature, linear between them; one row = constant. */
export interface AlphaSeries {
  readonly kelvin: readonly number[];
  readonly alpha: readonly number[];
}

export interface PlaneThermal {
  /** Node id -> temperature (K). */
  readonly temperature: ReadonlyMap<number, number>;
  readonly referenceK: number;
  /** Angle of material axis 1 from the global +x, radians (material axis 2 is 90 degrees further). */
  readonly axisAngle: number;
  /** In-plane secant CTE along material axes 1 and 2 (the same series twice for an isotropic CTE). */
  readonly axes: readonly [AlphaSeries, AlphaSeries];
  /**
   * Plane strain only: the secant CTE along the out-of-plane axis 3 and the Poisson ratio. The in-plane eigenstrain then gains nu alpha_3 (T - T_ref) on
   * both normal components (sigma_33 of the restrained thickness acts back in plane); absent = plane stress.
   */
  readonly outOfPlane?: {
    readonly series: AlphaSeries;
    readonly nu: number;
    /**
     * Orthotropic stiffness: the coupling k_i = -a_i3 / a33 = [nu13 E3 / E1, nu23 E3 / E2] along material axes 1 and 2 replaces nu (the eigenstrain gains
     * diag(k1, k2) alpha_3 dT, rotated into the crack frame); absent = isotropic, nu on both normal components.
     */
    readonly axisCoupling?: readonly [number, number];
  };
}

export interface PlaneExpansion {
  /** In-plane thermal strain [e11, e22, e12] (tensor shear) in the crack frame. */
  readonly strain: readonly [number, number, number];
  /** d(strain)/dT in the crack frame: alpha_s + (T - T_ref) d alpha_s / dT per axis, rotated. */
  readonly rate: readonly [number, number, number];
}

/** alpha_s(T) and its slope (piecewise constant; zero outside the table and for a constant series). */
function alphaAt(series: AlphaSeries, kelvin: number): readonly [number, number] {
  const { kelvin: ts, alpha } = series;
  const last = ts.length - 1;
  if (last < 1) return [alpha[0] ?? Number.NaN, 0];
  if (kelvin <= (ts[0] ?? Number.NaN)) return [alpha[0] ?? Number.NaN, 0];
  if (kelvin >= (ts[last] ?? Number.NaN)) return [alpha[last] ?? Number.NaN, 0];
  let [low, high] = [0, last];
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if ((ts[mid] ?? Number.NaN) <= kelvin) low = mid;
    else high = mid;
  }
  const [t0, t1, a0, a1] = [ts[low] ?? Number.NaN, ts[high] ?? Number.NaN, alpha[low] ?? Number.NaN, alpha[high] ?? Number.NaN];
  const slope = (a1 - a0) / (t1 - t0);
  return [a0 + slope * (kelvin - t0), slope];
}

/** One material axis: strain alpha_s (T - T_ref) and its derivative with respect to T. */
function axisStrain(series: AlphaSeries, kelvin: number, referenceK: number): readonly [number, number] {
  const [alpha, slope] = alphaAt(series, kelvin);
  const dT = kelvin - referenceK;
  return [alpha * dT, alpha + dT * slope];
}

/**
 * Thermal strain and its temperature derivative at `kelvin`, in the crack frame whose x1 axis is at `crackAngle` from the global +x.
 * @invariant eps = R diag(e1, e2) R^T with R the rotation of material axis 1 relative to the crack axis; isotropic series give e1 = e2 and no shear
 * @invariant plane strain (`outOfPlane`): eps* = eps + nu e3 I, rate* = rate + nu r3 I with e3 = alpha_s3 (T - T_ref) (the in-plane eigenstrain of the 3D state eps_33 = 0); with `axisCoupling` (orthotropic stiffness) nu I is R diag(k1, k2) R^T, eps*_p = eps_th,p - (a_p3 / a33) e3
 */
export function expansionAt(thermal: PlaneThermal, kelvin: number, crackAngle: number): PlaneExpansion {
  const [e1, r1] = axisStrain(thermal.axes[0], kelvin, thermal.referenceK);
  const [e2, r2] = axisStrain(thermal.axes[1], kelvin, thermal.referenceK);
  const { outOfPlane } = thermal;
  const [e3, r3] = outOfPlane === undefined ? [0, 0] : axisStrain(outOfPlane.series, kelvin, thermal.referenceK);
  const nu = outOfPlane === undefined ? 0 : outOfPlane.nu;
  const psi = thermal.axisAngle - crackAngle;
  const [c2, s2, cs] = [Math.cos(psi) ** 2, Math.sin(psi) ** 2, Math.sin(psi) * Math.cos(psi)];
  const coupling = outOfPlane?.axisCoupling;
  if (coupling !== undefined) {
    const [k1, k2] = coupling;
    const [n1, n2, n12] = [k1 * c2 + k2 * s2, k1 * s2 + k2 * c2, (k1 - k2) * cs];
    return {
      strain: [e1 * c2 + e2 * s2 + n1 * e3, e1 * s2 + e2 * c2 + n2 * e3, (e1 - e2) * cs + n12 * e3],
      rate: [r1 * c2 + r2 * s2 + n1 * r3, r1 * s2 + r2 * c2 + n2 * r3, (r1 - r2) * cs + n12 * r3],
    };
  }
  return {
    strain: [e1 * c2 + e2 * s2 + nu * e3, e1 * s2 + e2 * c2 + nu * e3, (e1 - e2) * cs],
    rate: [r1 * c2 + r2 * s2 + nu * r3, r1 * s2 + r2 * c2 + nu * r3, (r1 - r2) * cs],
  };
}
