/**
 * Fan operating point (TR-HVC-10, FR-HVC-09): the fan curve (Q, dp) by monotone cubic interpolation meets the system curve dp = K Q^2 (K from the index path drop
 * at the design flow); bisection on F_r(Q) - K Q^2 with the affinity laws for the speed ratio r (Q ~ r, dp ~ r^2, P ~ r^3): F_r(Q) = r^2 F(Q / r). Shaft power from a
 * power curve (P_r(Q) = r^3 P(Q / r)) or from a total efficiency (Q dp / eta); specific fan power SFP = P / Q.
 * @invariant pure; Q m3/s, dp Pa, P W; the fan curve must fall (non-increasing) so the intersection is unique; no intersection inside the table is a failure, never an extrapolation
 */

import type { FanData } from '../model';
import { curveProblem, evaluateCurve, monotoneCubic, type CurvePoint } from './curve';

const BISECTION_STEPS = 200;
/** Fan curves need this many points (a 2-point table is a line, not a curve). */
const MIN_FAN_POINTS = 3;

export interface FanPoint {
  readonly flowM3s: number;
  readonly pressurePa: number;
  readonly airPowerW: number;
  readonly shaftPowerW: number | null;
  /** Specific fan power, W per m3/s (null without power data). */
  readonly sfpWPerM3s: number | null;
  readonly systemK: number;
  readonly speedRatio: number;
}

/** Why `fan` is not a usable fan description, or null. */
export function fanProblem(fan: FanData): string | null {
  const curve = curveProblem(fan.curve, MIN_FAN_POINTS);
  if (curve !== null) return `curve ${curve}`;
  const points = fan.curve;
  if (points.some((point, k) => k > 0 && point[1] > (points[k - 1] as CurvePoint)[1]))
    return 'curve: pressure must not rise with flow (a falling fan curve)';
  if ((points[0] as CurvePoint)[1] === (points.at(-1) as CurvePoint)[1]) return 'curve: pressure must fall somewhere';
  if (fan.powerCurve !== undefined) {
    const power = curveProblem(fan.powerCurve, 2);
    if (power !== null) return `powerCurve ${power}`;
  }
  if (fan.powerCurve !== undefined && fan.efficiency !== undefined) return 'give powerCurve or efficiency, not both';
  if (fan.efficiency !== undefined && !(fan.efficiency > 0 && fan.efficiency <= 1)) return 'efficiency must be in (0, 1]';
  return null;
}

export type FanPointResult = { readonly ok: true; readonly point: FanPoint } | { readonly ok: false; readonly reason: string };

/** Operating point of `fan` at `speedRatio` on the system curve K Q^2 (K = systemK > 0). */
export function fanOperatingPoint(fan: FanData, systemK: number, speedRatio: number): FanPointResult {
  const curve = monotoneCubic(fan.curve);
  const [first, last] = [fan.curve[0] as CurvePoint, fan.curve.at(-1) as CurvePoint];
  const fanAt = (flow: number): number => speedRatio * speedRatio * evaluateCurve(curve, flow / speedRatio);
  const gap = (flow: number): number => fanAt(flow) - systemK * flow * flow;
  let [lo, hi] = [speedRatio * first[0], speedRatio * last[0]];
  if (gap(lo) < 0)
    return { ok: false, reason: `the system curve is above the fan curve already at its lowest flow ${+lo.toFixed(4)} m3/s (stalled)` };
  if (gap(hi) > 0)
    return {
      ok: false,
      reason: `the fan curve is still above the system curve at its largest flow ${+hi.toFixed(4)} m3/s: extend the table to free delivery`,
    };
  for (let step = 0; step < BISECTION_STEPS; step++) {
    const mid = 0.5 * (lo + hi);
    if (gap(mid) > 0) lo = mid;
    else hi = mid;
  }
  const flowM3s = 0.5 * (lo + hi);
  const pressurePa = fanAt(flowM3s);
  const airPowerW = flowM3s * pressurePa;
  let shaftPowerW: number | null = null;
  if (fan.powerCurve !== undefined) {
    const power = monotoneCubic(fan.powerCurve);
    const [from, to] = [fan.powerCurve[0] as CurvePoint, fan.powerCurve.at(-1) as CurvePoint];
    const reference = flowM3s / speedRatio;
    if (reference < from[0] - 1e-12 || reference > to[0] + 1e-12)
      return {
        ok: false,
        reason: `the power curve (${from[0]} to ${to[0]} m3/s) does not cover the operating flow ${+reference.toFixed(4)} m3/s at speed ratio 1`,
      };
    shaftPowerW = speedRatio * speedRatio * speedRatio * evaluateCurve(power, reference);
  } else if (fan.efficiency !== undefined) shaftPowerW = airPowerW / fan.efficiency;
  return {
    ok: true,
    point: {
      flowM3s,
      pressurePa,
      airPowerW,
      shaftPowerW,
      sfpWPerM3s: shaftPowerW === null ? null : shaftPowerW / flowM3s,
      systemK,
      speedRatio,
    },
  };
}
