/**
 * Double-acting hydraulic cylinder behind a meter-in orifice (PHY-23 FR-DRV-07, VC-DRV-28), SI. The driven chamber is fed from the supply through the
 * orifice, the other chamber is at tank pressure (gauge 0). Steady state, then the compressible chamber on a moving mass for the transient.
 *   steady:      p = F / A, Q = Cd Av sqrt(2 (ps - p) / rho), v = Q / A (stalled when F >= ps A)
 *   transient:   m dv/dt = p A - F,  dp/dt = (beta / V) (Q(p) - A v)   (v held at 0 while p A <= F)
 *   linearised:  s^2 + (beta Kc / V) s + beta A^2 / (V m) = 0,  Kc = Cd Av / sqrt(2 rho (ps - p))
 */

export interface HydraulicSpec {
  readonly boreM: number;
  /** Rod diameter, m (0 = no rod: both areas equal the bore area). */
  readonly rodM: number;
  readonly supplyPa: number;
  readonly orificeM2: number;
  readonly dischargeCoefficient: number;
  readonly densityKgM3: number;
  /** Load force against the motion, N (>= 0). */
  readonly loadN: number;
  readonly direction: 'extend' | 'retract';
}

export interface Chamber {
  /** Fluid bulk modulus, Pa. */
  readonly bulkModulusPa: number;
  /** Volume of the driven chamber at the working position, m³. */
  readonly volumeM3: number;
  /** Moving mass (piston, rod, load), kg. */
  readonly massKg: number;
}

export interface Steady {
  readonly drivenAreaM2: number;
  readonly pressurePa: number;
  readonly flowM3s: number;
  readonly speedMS: number;
  /** True when the load needs the whole supply pressure (F >= ps A): nothing moves. */
  readonly stalled: boolean;
}

export const circleArea = (diameterM: number): number => (Math.PI * diameterM * diameterM) / 4;

/** Area the supply pressure acts on: the cap (extend) or the annulus (retract). */
const drivenArea = (spec: HydraulicSpec): number =>
  spec.direction === 'extend' ? circleArea(spec.boreM) : circleArea(spec.boreM) - circleArea(spec.rodM);

/** Flow through the orifice for a pressure drop dp = supply - chamber, m³/s (zero when the chamber is above the supply: no check valve is modelled). */
export function orificeFlow(spec: HydraulicSpec, drop: number): number {
  return drop <= 0 ? 0 : spec.dischargeCoefficient * spec.orificeM2 * Math.sqrt((2 * drop) / spec.densityKgM3);
}

export function steadyState(spec: HydraulicSpec): Steady {
  const area = drivenArea(spec);
  const pressure = spec.loadN / area;
  if (pressure >= spec.supplyPa) return { drivenAreaM2: area, pressurePa: spec.supplyPa, flowM3s: 0, speedMS: 0, stalled: true };
  const flow = orificeFlow(spec, spec.supplyPa - pressure);
  return { drivenAreaM2: area, pressurePa: pressure, flowM3s: flow, speedMS: flow / area, stalled: false };
}

/** Natural frequency (rad/s) and damping ratio of the chamber-on-mass oscillator linearised about the steady operating point. */
export function linearised(spec: HydraulicSpec, chamber: Chamber): { omega: number; zeta: number } | null {
  const steady = steadyState(spec);
  if (steady.stalled) return null;
  const area = steady.drivenAreaM2;
  const omega = Math.sqrt((chamber.bulkModulusPa * area * area) / (chamber.volumeM3 * chamber.massKg));
  const flowGain = (spec.dischargeCoefficient * spec.orificeM2) / Math.sqrt(2 * spec.densityKgM3 * (spec.supplyPa - steady.pressurePa));
  return { omega, zeta: (flowGain / (2 * area)) * Math.sqrt((chamber.bulkModulusPa * chamber.massKg) / chamber.volumeM3) };
}

export interface Transient {
  /** First time the speed reaches 95 % of the steady speed, s; null when it does not within the horizon. */
  readonly riseTimeS: number | null;
  /** Peak speed over the steady speed minus 1 (0 when it never overshoots). */
  readonly overshoot: number;
  readonly finalSpeedMS: number;
  readonly horizonS: number;
}

/** Valve opened at t = 0 with the cylinder at rest and the chamber at tank pressure: RK4 on (v, p) at a step of 1/50 of the natural period. */
export function stepResponse(spec: HydraulicSpec, chamber: Chamber, horizonS: number): Transient {
  const steady = steadyState(spec);
  const modes = linearised(spec, chamber);
  if (steady.stalled || modes === null) return { riseTimeS: null, overshoot: 0, finalSpeedMS: 0, horizonS };
  const area = steady.drivenAreaM2;
  const step = Math.min(horizonS / 100, (2 * Math.PI) / modes.omega / 50);
  const derivative = (v: number, p: number): [number, number] => {
    const holding = v <= 0 && p * area <= spec.loadN;
    const dv = holding ? 0 : (p * area - spec.loadN) / chamber.massKg;
    return [dv, (chamber.bulkModulusPa / chamber.volumeM3) * (orificeFlow(spec, spec.supplyPa - p) - area * v)];
  };
  let [v, p, t] = [0, 0, 0];
  let peak = 0;
  let rise: number | null = null;
  const steps = Math.ceil(horizonS / step);
  for (let i = 0; i < steps; i++) {
    const [a1, b1] = derivative(v, p);
    const [a2, b2] = derivative(Math.max(0, v + 0.5 * step * a1), p + 0.5 * step * b1);
    const [a3, b3] = derivative(Math.max(0, v + 0.5 * step * a2), p + 0.5 * step * b2);
    const [a4, b4] = derivative(Math.max(0, v + step * a3), p + step * b3);
    v = Math.max(0, v + (step / 6) * (a1 + 2 * a2 + 2 * a3 + a4));
    p += (step / 6) * (b1 + 2 * b2 + 2 * b3 + b4);
    t += step;
    peak = Math.max(peak, v);
    if (rise === null && v >= 0.95 * steady.speedMS) rise = t;
  }
  return { riseTimeS: rise, overshoot: Math.max(0, peak / steady.speedMS - 1), finalSpeedMS: v, horizonS };
}
