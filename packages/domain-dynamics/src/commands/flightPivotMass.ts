/** Mass of a pivoting wing (13 FLT M4b, FLT-D50): set_pivot_wing_mass gives a servo-pivoted aero surface its mass, centre of mass, inertia and pivot axis. */

import type { CommandResult } from '@core/commands/types';
import { defineCommand, vec3, z } from '@core/commands/schema';
import { changed, failer } from '@core/commands/noop';
import { flightOf } from '../flight/model';
import type { PivotBody } from '../flight/pivotMass';

const format = (value: number): string => value.toPrecision(4);

/**
 * @affects replaces aeroSurfaces[surface].pivotBody in doc.flight (affected: [surfaceId])
 * @invariant the body's own mass, centre of mass and inertia include the wing at pivot 0 (the modelled pose); the run refuses a wing mass >= the body mass
 * @invariant the pivot axis is the spanwise (flow-frame y) axis of the surface through axisPoint; inertiaKgM2 is principal about the wing's own centre of mass, axes = body axes at pivot 0
 * @failure unknown surface, a surface without a pivot servo, a non-finite or non-positive mass, a negative inertia -> no-op
 */
export const setPivotWingMass = defineCommand({
  name: 'set_pivot_wing_mass',
  description:
    'Give a servo-pivoted aero surface (generate_aero_table with pivotsDeg + servo) the mass that turns with it (13 FLT M4b). run_flight then treats the wing as a ' +
    'mass-property contribution of the vehicle body at pivot angle 0 (the modelled pose, whose mass, centre of mass and inertia already include the wing): the ' +
    "vehicle's centre of mass and inertia tensor follow the pivot angle (parallel axis + rotation; reported in the series as vehicleMass.centreShiftM / inertiaDiagKgM2 and in the metrics as aero[id].hinge.vehicleMassProperties), the " +
    'weight of the displaced wing mass torques the vehicle about its modelled centre of mass, and every step the hinge reaction is computed from the wing alone (Newton-Euler: aero force and moment, gravity, linear and angular ' +
    'acceleration of the wing, gyroscopic and pivot-rate terms): aero[id].hinge has the last step, the peak force |F| N, moment |M| N·m and axial moment (what the pivot servo holds) with their times; detail "series" adds hinge[id].forceN / momentNm / axialMomentNm per sample (the load the vehicle exerts on the wing at the hinge, body axes). ' +
    "Quasi-static for the vehicle (FLT-D50): the flight controller and the physics engine keep the vehicle's pivot-0 inertia (only the torque m·Δc × (g − a) of the displaced mass, the specific force: its weight when supported, zero in free fall, is applied); the aero surface stays one lumped force at its moment centre; the whole surface is the pivoting wing. " +
    'The pivot servo is an ideal rate limiter: its start / stop impulse is not in the peaks, aero[id].hinge.peakSlewImpulseNms reports it (axial inertia x rate change). run_flight warns FLT_PIVOT_INERTIA_NOT_COUPLED, trim_flight / linearize_flight FLT_TRIM_PIVOT_MASS_IGNORED, and a wing whose inertia terms leave the body inertia not positive definite is refused. Replaces an earlier setting of the same surface. No limits are checked: hinge loads are reported, not judged.',
  params: z.object({
    surface: z.string().describe('Id of the aero surface (generate_aero_table id) with a pivot servo.'),
    massKg: z.number().positive().describe('Mass of the pivoting wing, kg. Must be smaller than the body mass (checked at run time).'),
    centreOfMass: vec3('Centre of mass of the wing at pivot 0, in the BODY axes, document units.'),
    axisPoint: vec3('A point on the spanwise pivot axis, body axes, document units (the pivotPoint of the generate_aero_table sweep).'),
    inertiaKgM2: z
      .tuple([z.number().min(0), z.number().min(0), z.number().min(0)])
      .optional()
      .describe(
        'Principal inertia of the wing about its own centre of mass [Ixx, Iyy, Izz], kg·m², axes = body axes at pivot 0. Default [0, 0, 0] (a point mass).',
      ),
  }),
  run: (doc, params): CommandResult => {
    const fail = failer(doc, 'set_pivot_wing_mass');
    const flight = flightOf(doc);
    const surfaces = flight.aeroSurfaces ?? {};
    const surface = Object.hasOwn(surfaces, params.surface) ? surfaces[params.surface] : undefined;
    if (surface === undefined) return fail(`no aero surface '${params.surface}' (generate_aero_table first)`);
    if (surface.servo === null)
      return fail(`aero surface '${params.surface}' has no pivot servo (generate_aero_table with pivotsDeg and servo)`);
    const pivotBody: PivotBody = {
      massKg: params.massKg,
      centreOfMass: params.centreOfMass,
      inertiaKgM2: params.inertiaKgM2 ?? [0, 0, 0],
      axisPoint: params.axisPoint,
    };
    return changed(
      { ...doc, flight: { ...flight, aeroSurfaces: { ...surfaces, [params.surface]: { ...surface, pivotBody } } } },
      `set_pivot_wing_mass: '${params.surface}' pivots a wing of ${format(params.massKg)} kg, inertia [${pivotBody.inertiaKgM2.map(format).join(', ')}] kg·m²` +
        `${params.inertiaKgM2 === undefined ? ' (defaulted: point mass)' : ''}; run_flight reports its hinge loads and the vehicle's centre of mass / inertia at the pivot angle.`,
      [params.surface],
    );
  },
});
