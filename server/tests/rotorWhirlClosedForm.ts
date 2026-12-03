/**
 * Forward / backward whirl frequencies of a rigid block (mass m, transverse inertia Id, polar inertia Ip) on the free end of a MASSLESS cantilever shaft that spins at Omega: the
 * overhung-disk model of rotordynamics (rigid disk, Jeffcott-type, with the gyroscopic coupling between tilt and translation); Genta, "Dynamics of Rotating Systems" (Springer 2005), chapters on the
 * rigid disc and the Jeffcott / overhung rotor, and Lalanne and Ferraris, "Rotordynamics Prediction in Engineering" (Wiley 1998), chapters 3-4 (gyroscopic moment of a rigid disc).
 *
 * Derivation (here, so the reference is checkable). Complex coordinates p = x + i y of the shaft end face and psi = slope_x + i slope_y; the disk centre sits h = t / 2 beyond the face (p_c = p + h psi).
 * Rigid disk: m p_c'' = F, Id psi'' - i Ip Omega psi' = M (the gyroscopic term); shaft (Timoshenko cantilever of length L, Cowper shear factor, Phi = 12 E I / (kappa G A L^2)):
 *   k11 = 12 E I / ((1 + Phi) L^3), k12 = -6 E I / ((1 + Phi) L^2), k22 = (4 + Phi) E I / ((1 + Phi) L).
 * With q ~ e^(i nu t) (nu > 0 forward: the orbit turns with the spin, nu < 0 backward) the frequency equation is
 *   (k11 - m nu^2) (k22 + Ip Omega nu - J nu^2) - (k12 - m h nu^2)^2 = 0,   J = Id + m h^2,
 * a quartic in nu with four real roots: two forward (nu > 0), two backward (nu < 0).
 */

export interface RigidBlockOnShaft {
  /** Young's modulus, Poisson ratio, square section side and free length of the shaft (N-mm-t-s). */
  readonly shaft: { readonly E: number; readonly nu: number; readonly side: number; readonly length: number };
  /** Mass, transverse and polar inertia about the block centre, and the distance of the centre from the shaft end face. */
  readonly block: { readonly mass: number; readonly transverse: number; readonly polar: number; readonly offset: number };
}

/** Frequencies in Hz of the whirl modes at `rpm`, ascending: `forward` and `backward` (two each). */
export function whirlHz(model: RigidBlockOnShaft, rpm: number): { forward: number[]; backward: number[] } {
  const { E, nu, side, length } = model.shaft;
  const { mass, transverse, polar, offset } = model.block;
  const inertia = (side * side * side * side) / 12;
  const area = side * side;
  const shear = E / (2 * (1 + nu));
  const kappa = (10 * (1 + nu)) / (12 + 11 * nu);
  const phi = (12 * E * inertia) / (kappa * shear * area * length * length);
  const k11 = (12 * E * inertia) / ((1 + phi) * length * length * length);
  const k12 = (-6 * E * inertia) / ((1 + phi) * length * length);
  const k22 = ((4 + phi) * E * inertia) / ((1 + phi) * length);
  const gyro = polar * ((2 * Math.PI * rpm) / 60);
  const rotary = transverse + mass * offset * offset;
  const determinant = (x: number): number => (k11 - mass * x * x) * (k22 + gyro * x - rotary * x * x) - (k12 - mass * offset * x * x) ** 2;
  const roots: number[] = [];
  const step = 0.05;
  const limit = 60000;
  let previous = determinant(-limit);
  for (let x = -limit + step; x <= limit; x += step) {
    const value = determinant(x);
    if (previous * value < 0) {
      let [low, high] = [x - step, x];
      for (let iteration = 0; iteration < 80; iteration += 1) {
        const middle = (low + high) / 2;
        if (determinant(low) * determinant(middle) <= 0) high = middle;
        else low = middle;
      }
      roots.push((low + high) / 2 / (2 * Math.PI));
    }
    previous = value;
  }
  return {
    forward: roots.filter((root) => root > 0),
    backward: roots
      .filter((root) => root < 0)
      .map((root) => -root)
      .reverse(),
  };
}
