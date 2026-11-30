/** Two-degree-of-freedom growth of a semi-elliptical surface crack (PHY-08 TR-FRC-34): depth a at phi 90 deg, half length c at phi 0, one growth law at both points. */

import { RUNOUT_CYCLES, type CurvePoint, type GrowthLife, type StopReason } from './growthTypes';
import { surfaceBeta, surfaceRangeProblem, type SolvedGeometry } from './kSolutions';
import { growthPerBlock, type GrowthSetup } from './setup';
import { pow } from '@lib/pow';

type Surface = Extract<SolvedGeometry, { kind: 'surface_semi_elliptical' }>;

interface Front {
  readonly a: number;
  readonly c: number;
}

const kAtPhi =
  (geometry: Surface, c: number, phi: number) =>
  (a: number, sigma: number): number =>
    surfaceBeta(geometry, a, c, phi) * sigma * Math.sqrt(Math.PI * a);

/** Growth per block [m] of the depth (deepest point) and of the half length (surface point), with the extrapolation flag. */
function ratesAt(setup: GrowthSetup, geometry: Surface, front: Front): { da: number; dc: number; extrapolated: boolean } {
  const deep = growthPerBlock(setup, front.a, kAtPhi(geometry, front.c, Math.PI / 2));
  const surface = growthPerBlock(setup, front.a, kAtPhi(geometry, front.c, 0));
  return { da: deep.perBlock, dc: surface.perBlock, extrapolated: deep.extrapolated || surface.extrapolated };
}

/** Peak stress intensity [MPa sqrt(m)] along the front: larger of the deepest and surface points at the block's peak stress. */
function surfaceKmax(geometry: Surface, front: Front, sigmaPeak: number): number {
  return Math.max(kAtPhi(geometry, front.c, Math.PI / 2)(front.a, sigmaPeak), kAtPhi(geometry, front.c, 0)(front.a, sigmaPeak));
}

/** First stop reached at `front`, or null. */
function violation(setup: GrowthSetup, geometry: Surface, front: Front): StopReason | null {
  if (setup.aTarget !== null && front.a >= setup.aTarget) return 'target';
  if (surfaceRangeProblem(front.a, front.c, geometry.t, geometry.b) !== null) return 'geometry_limit';
  return surfaceKmax(geometry, front, setup.residualStress ?? setup.sigmaPeak) >= setup.kc ? 'fracture' : null;
}

/**
 * Life of a surface crack from (a0, c0); the fracture stop uses the residual stress (else the peak stress). No surface-point closure correction (Newman-Raju 0.9^m at phi = 0) is applied: the same law at both points.
 * Life of a surface crack from (a0, c0): explicit midpoint steps in blocks with da/a and dc/c <= maxDaOverA.
 * @invariant stops at the first of aTarget, K >= Kc at the deepest or surface point, a/t >= 1, a/c outside [0.2, 2] or c/b >= 0.5, 1e8 cycles; the stop point is located by bisection on the step
 * @failure vanishing rates at both points -> stopReason arrest (life Infinity)
 */
export function surfaceLife(setup: GrowthSetup, geometry: Surface, samples: number): GrowthLife {
  const count = Math.max(2, Math.floor(samples));
  const start: Front = { a: geometry.a, c: geometry.c };
  const point = (cycles: number, front: Front): CurvePoint => ({
    N: cycles,
    aM: front.a,
    cM: front.c,
    KmaxMPaSqrtM: surfaceKmax(geometry, front, setup.sigmaPeak),
  });
  const curve: CurvePoint[] = [point(0, start)];
  const initial = violation(setup, geometry, start);
  if (initial !== null)
    return {
      lifeBlocks: 0,
      lifeCycles: 0,
      aFinalM: start.a,
      cFinalM: start.c,
      stopReason: initial === 'target' ? 'target' : 'initial_critical',
      curve,
      extrapolated: false,
    };
  const ratio = geometry.t / start.a;
  let front = start;
  let blocks = 0;
  let extrapolated = false;
  let nextSample = 1;
  const result = (reason: StopReason, at: Front, atBlocks: number): GrowthLife => {
    const cycles = Math.min(atBlocks * setup.cyclesPerBlock, RUNOUT_CYCLES);
    curve.push(point(cycles, at));
    return {
      lifeBlocks: cycles / setup.cyclesPerBlock,
      lifeCycles: cycles,
      aFinalM: at.a,
      cFinalM: at.c,
      stopReason: reason,
      curve,
      extrapolated,
    };
  };
  for (;;) {
    const first = ratesAt(setup, geometry, front);
    extrapolated ||= first.extrapolated;
    const span = Math.min(
      first.da > 0 ? (setup.maxDaOverA * front.a) / first.da : Infinity,
      first.dc > 0 ? (setup.maxDaOverA * front.c) / first.dc : Infinity,
    );
    if (!Number.isFinite(span))
      return { ...result('arrest', front, blocks), lifeBlocks: Number.POSITIVE_INFINITY, lifeCycles: Number.POSITIVE_INFINITY };
    const halfway: Front = { a: front.a + (first.da * span) / 2, c: front.c + (first.dc * span) / 2 };
    const slope = surfaceRangeProblem(halfway.a, halfway.c, geometry.t, geometry.b) === null ? ratesAt(setup, geometry, halfway) : first;
    const advance = (fraction: number): Front => ({ a: front.a + slope.da * span * fraction, c: front.c + slope.dc * span * fraction });
    const runoutAt =
      (blocks + span) * setup.cyclesPerBlock >= RUNOUT_CYCLES ? (RUNOUT_CYCLES / setup.cyclesPerBlock - blocks) / span : Infinity;
    const end = advance(1);
    if (runoutAt >= 1 && violation(setup, geometry, end) === null) {
      blocks += span;
      front = end;
      while (nextSample < count && front.a >= start.a * pow(ratio, nextSample / count)) {
        curve.push(point(blocks * setup.cyclesPerBlock, front));
        nextSample += 1;
      }
      continue;
    }
    const limit = Math.min(1, runoutAt);
    if (violation(setup, geometry, advance(limit)) === null) return result('runout', advance(limit), blocks + span * limit);
    const stop = bisectStop(setup, geometry, advance, limit);
    return result(stop.reason, advance(stop.fraction), blocks + span * stop.fraction);
  }
}

/** Smallest step fraction in (0, limit] at which the front violates a stop, with that stop (bisection, 60 halvings; `limit` is known to violate). */
function bisectStop(
  setup: GrowthSetup,
  geometry: Surface,
  advance: (fraction: number) => Front,
  limit: number,
): { fraction: number; reason: StopReason } {
  let low = 0;
  let high = limit;
  let reason: StopReason = violation(setup, geometry, advance(limit)) ?? 'fracture';
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    const found = violation(setup, geometry, advance(mid));
    if (found === null) low = mid;
    else {
      high = mid;
      reason = found;
    }
  }
  return { fraction: high, reason };
}
