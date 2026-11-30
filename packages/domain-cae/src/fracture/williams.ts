/** Williams near-tip fields of unit mode I / mode II (K = 1) in the crack frame (x1 ahead of the tip, x2 normal): the auxiliary fields of the interaction integral. */

export interface Material2D {
  readonly E: number;
  readonly nu: number;
  readonly state: 'plane_strain' | 'plane_stress';
}

/** Kolosov constant: 3 - 4 nu (plane strain), (3 - nu) / (1 + nu) (plane stress). */
const kolosov = (m: Material2D): number => (m.state === 'plane_strain' ? 3 - 4 * m.nu : (3 - m.nu) / (1 + m.nu));

/** E' of the K - J relation: E (plane stress), E / (1 - nu^2) (plane strain). */
export const effectiveModulus = (m: Material2D): number => (m.state === 'plane_strain' ? m.E / (1 - m.nu * m.nu) : m.E);

/** In-plane stress [s11, s22, s12] of the strain [e11, e22, e12] (tensor shear strain). */
export function hooke(m: Material2D, e11: number, e22: number, e12: number): readonly [number, number, number] {
  const shear = (m.E / (1 + m.nu)) * e12;
  if (m.state === 'plane_stress') {
    const c = m.E / (1 - m.nu * m.nu);
    return [c * (e11 + m.nu * e22), c * (e22 + m.nu * e11), shear];
  }
  const c = m.E / ((1 + m.nu) * (1 - 2 * m.nu));
  return [c * ((1 - m.nu) * e11 + m.nu * e22), c * ((1 - m.nu) * e22 + m.nu * e11), shear];
}

/** In-plane strain [e11, e22, e12] of the stress [s11, s22, s12] (inverse of `hooke`). */
function compliance(m: Material2D, s11: number, s22: number, s12: number): readonly [number, number, number] {
  const k = 1 + m.nu;
  if (m.state === 'plane_stress') return [(s11 - m.nu * s22) / m.E, (s22 - m.nu * s11) / m.E, (k / m.E) * s12];
  return [(k / m.E) * ((1 - m.nu) * s11 - m.nu * s22), (k / m.E) * ((1 - m.nu) * s22 - m.nu * s11), (k / m.E) * s12];
}

export interface AuxField {
  /** du1/dx1 and du2/dx1 of the auxiliary displacement. */
  readonly du1: number;
  readonly du2: number;
  /** Stress [s11, s22, s12]. */
  readonly stress: readonly [number, number, number];
  /** Strain [e11, e22, e12]. */
  readonly strain: readonly [number, number, number];
}

/**
 * Auxiliary field of unit mode `mode` at the crack-frame point (x, y), r > 0.
 * @invariant displacement u = K / (2 mu) sqrt(r / 2 pi) g(theta); du/dx1 = K / (2 mu sqrt(2 pi r)) (cos(theta) g / 2 - sin(theta) g')
 */
export function auxField(mode: 'I' | 'II', x: number, y: number, m: Material2D): AuxField {
  const r = Math.hypot(x, y);
  const t = Math.atan2(y, x);
  const [ch, sh, c3, s3] = [Math.cos(t / 2), Math.sin(t / 2), Math.cos((3 * t) / 2), Math.sin((3 * t) / 2)];
  const [ct, st] = [Math.cos(t), Math.sin(t)];
  const kappa = kolosov(m);
  const mu = m.E / (2 * (1 + m.nu));
  const root = Math.sqrt(2 * Math.PI * r);
  const scale = 1 / (2 * mu * root);
  let g1: number;
  let g2: number;
  let d1: number;
  let d2: number;
  let stress: readonly [number, number, number];
  if (mode === 'I') {
    g1 = ch * (kappa - ct);
    g2 = sh * (kappa - ct);
    d1 = -0.5 * sh * (kappa - ct) + ch * st;
    d2 = 0.5 * ch * (kappa - ct) + sh * st;
    stress = [(ch * (1 - sh * s3)) / root, (ch * (1 + sh * s3)) / root, (sh * ch * c3) / root];
  } else {
    g1 = sh * (kappa + 2 + ct);
    g2 = -ch * (kappa - 2 + ct);
    d1 = 0.5 * ch * (kappa + 2 + ct) - sh * st;
    d2 = 0.5 * sh * (kappa - 2 + ct) + ch * st;
    stress = [(-sh * (2 + ch * c3)) / root, (sh * ch * c3) / root, (ch * (1 - sh * s3)) / root];
  }
  return {
    du1: scale * (0.5 * ct * g1 - st * d1),
    du2: scale * (0.5 * ct * g2 - st * d2),
    stress,
    strain: compliance(m, stress[0], stress[1], stress[2]),
  };
}
