/** Aero surface numbers of a flight run (13 FLT M4, FR-FLT-08): angle-of-attack and pivot ranges, lift / drag, peak load, table validity and staleness. */

import type { Vec3 } from '@core/model/vectors';
import { AERO, AERO_SLOTS, HINGE_AT } from './aeroBlock';
import type { Inertia3 } from './controller';
import { HINGE } from './hingeBlock';
import { pivotedMassProperties, type PivotedMassProperties } from './pivotMass';
import type { FlightLoop } from './flightBlock';
import { aeroBase } from './flightBlock';

/** Hinge reaction of a pivoting wing mass (FLT-D50): last step, exact peaks of the run (|F|, |M|, |axial moment|) and the vehicle's mass properties at the final pivot. */
interface HingeMetrics {
  /** Load the vehicle exerts on the wing at the hinge, body axes. */
  readonly final: { readonly forceN: Vec3; readonly momentNm: Vec3; readonly axialNm: number };
  readonly peakForceN: number;
  readonly peakForceTimeS: number;
  readonly peakMomentNm: number;
  readonly peakMomentTimeS: number;
  readonly peakAxialNm: number;
  readonly peakAxialTimeS: number;
  /** Largest angular impulse about the axis of a servo start / stop, (I_axis) |Δδ̇|, N·m·s: not in the peaks (the rate limiter is ideal). */
  readonly peakSlewImpulseNms: number;
  readonly peakSlewImpulseTimeS: number;
  /** The vehicle's mass, centre-of-mass shift and inertia with every pivoting wing at its final pivot angle. */
  readonly vehicleMassProperties: PivotedMassProperties;
}

export interface AeroSurfaceMetrics {
  readonly bodyId: string;
  readonly alphaDeg: { readonly min: number; readonly max: number; readonly final: number };
  readonly pivotDeg: { readonly final: number };
  readonly finalCl: number;
  readonly finalCd: number;
  readonly finalLiftN: number;
  readonly finalDragN: number;
  readonly peakLiftN: number;
  readonly peakLiftTimeS: number;
  readonly validAlphaDeg: readonly [number, number];
  /** Share of the physics steps with the angle of attack or pivot angle outside the table. */
  readonly outsideFraction: number;
  /** Share of the physics steps beyond the stall angle (Viterna–Corrigan continuation); 0 without a post-stall model. */
  readonly postStallFraction: number;
  /** Present when the surface has a pivoting wing mass (set_pivot_wing_mass) and a servo. */
  readonly hinge?: HingeMetrics;
  /** The body (or its entities) changed since the table was generated. */
  readonly stale: boolean;
  readonly unverified: boolean;
}

/** Per-surface metrics of `loop` read from the final aux state (`final(slot)`), with their warnings. */
export function aeroMetrics(
  loop: FlightLoop,
  final: (slot: number) => number,
  physicsSteps: number,
  staleIds: readonly string[],
  vehicle: { readonly massKg: number; readonly inertia: Inertia3 },
): { readonly surfaces: Record<string, AeroSurfaceMetrics>; readonly warnings: string[] } {
  const warnings: string[] = [];
  const surfaces: Record<string, AeroSurfaceMetrics> = {};
  const wings = loop.aero.flatMap(({ hinge }, i) =>
    hinge === null ? [] : [{ hinge, deg: final(aeroBase(loop) + AERO_SLOTS * i + AERO.pivot) }],
  );
  const total = pivotedMassProperties(vehicle.massKg, vehicle.inertia, wings);
  loop.aero.forEach(({ surface, hinge }, i) => {
    const at = (field: number): number => final(aeroBase(loop) + AERO_SLOTS * i + field);
    const at3 = (field: number): Vec3 => [at(field), at(field + 1), at(field + 2)];
    const outside = at(AERO.outsideSteps);
    const postStall = at(AERO.postStallSteps);
    const stale = staleIds.includes(surface.id);
    surfaces[surface.id] = {
      bodyId: surface.bodyId,
      alphaDeg: { min: at(AERO.minAlpha), max: at(AERO.maxAlpha), final: at(AERO.alpha) },
      pivotDeg: { final: at(AERO.pivot) },
      finalCl: at(AERO.cl),
      finalCd: at(AERO.cd),
      finalLiftN: at(AERO.lift),
      finalDragN: at(AERO.drag),
      peakLiftN: at(AERO.peakLift),
      peakLiftTimeS: at(AERO.peakLiftTime),
      validAlphaDeg: surface.validAlphaDeg,
      outsideFraction: outside / Math.max(1, physicsSteps),
      postStallFraction: postStall / Math.max(1, physicsSteps),
      ...(hinge === null
        ? {}
        : {
            hinge: {
              final: { forceN: at3(HINGE_AT + HINGE.force), momentNm: at3(HINGE_AT + HINGE.moment), axialNm: at(HINGE_AT + HINGE.axial) },
              peakForceN: at(HINGE_AT + HINGE.peakForce),
              peakForceTimeS: at(HINGE_AT + HINGE.peakForceTime),
              peakMomentNm: at(HINGE_AT + HINGE.peakMoment),
              peakMomentTimeS: at(HINGE_AT + HINGE.peakMomentTime),
              peakAxialNm: at(HINGE_AT + HINGE.peakAxial),
              peakAxialTimeS: at(HINGE_AT + HINGE.peakAxialTime),
              peakSlewImpulseNms: at(HINGE_AT + HINGE.peakSlewImpulse),
              peakSlewImpulseTimeS: at(HINGE_AT + HINGE.peakSlewImpulseTime),
              vehicleMassProperties: total,
            },
          }),
      stale,
      unverified: surface.unverified || stale,
    };
    if (outside > 0)
      warnings.push(
        `FLT_AERO_OUTSIDE_TABLE: surface '${surface.id}' flew at α ${at(AERO.minAlpha).toPrecision(3)}° to ${at(AERO.maxAlpha).toPrecision(3)}°, outside its table [${surface.table.alphaDeg[0]}, ${surface.table.alphaDeg[surface.table.alphaDeg.length - 1]}]° (or its pivot range) for ${((100 * outside) / Math.max(1, physicsSteps)).toPrecision(3)} % of the steps: the coefficients were held at the table edge`,
      );
    if (postStall > 0)
      warnings.push(
        `FLT_AERO_POST_STALL: surface '${surface.id}' flew beyond its stall for ${((100 * postStall) / Math.max(1, physicsSteps)).toPrecision(3)} % of the steps (Viterna–Corrigan static curve, Cm held at the stall value)`,
      );
    if (hinge !== null)
      warnings.push(
        `FLT_PIVOT_INERTIA_NOT_COUPLED: surface '${surface.id}' has a pivoting wing mass: the engine and the controller keep the vehicle's pivot-0 mass properties and only the displaced-weight torque is fed back; the hinge loads include the inertial terms, the vehicle mass properties are reported, not integrated`,
      );
    if (stale)
      warnings.push(
        `FLT_AERO_TABLE_STALE: the body '${surface.bodyId}' or its entities changed since the table of '${surface.id}' was generated: run generate_aero_table again`,
      );
  });
  return { surfaces, warnings };
}
