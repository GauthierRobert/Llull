/** size_hydraulic_cylinder: speed, pressure, flow and power of a double-acting cylinder behind a meter-in orifice, with the chamber transient when compressibility is given. */

import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { failer, report } from '@core/commands/noop';
import { type Chamber, type HydraulicSpec, circleArea, linearised, steadyState, stepResponse } from '../sim/hydraulic/hydraulicLaws';

interface ChamberReport {
  readonly naturalFrequencyHz: number | null;
  readonly dampingRatio: number | null;
  readonly riseTimeS: number | null;
  readonly overshoot: number;
  readonly finalSpeedMS: number;
  readonly horizonS: number;
}

const NAME = 'size_hydraulic_cylinder';
/** Horizon of the transient: this many natural periods, at least 0.2 s. */
const TRANSIENT_PERIODS = 40;
const MIN_HORIZON = 0.2;

/**
 * @affects nothing — read-only; data { drivenAreaM2, pressurePa, flowM3s, speedMS, stalled, hydraulicPowerW, loadPowerW, throttlingLossW, efficiency, maxForceN, strokeTimeS?, chamber? }
 * @invariant steady state of the meter-in circuit: p = F / A, Q = Cd Av sqrt(2 (ps - p) / rho), v = Q / A, rod-side chamber at tank pressure; power balance ps Q = F v + (ps - p) Q
 * @failure non-positive geometry / pressures, rod not smaller than the bore, a negative (assisting) load or a discharge coefficient above 1 -> rejected by the schema (invalid params);  a load at or above supply · area -> stalled (speed 0)
 */
export const sizeHydraulicCylinder = defineCommand({
  name: NAME,
  annotations: { readOnly: true },
  description:
    'Size a double-acting hydraulic cylinder fed through a meter-in orifice from a constant supply pressure (the other chamber open to tank): steady extension / retraction ' +
    'speed, working pressure, flow, hydraulic and load power, the throttling loss in the orifice, and the largest force (supply x area). ' +
    'p = load / area; Q = Cd · orifice area · sqrt(2 (supply - p) / density); speed = Q / area. A load that needs the whole supply pressure stalls the cylinder (speed 0). ' +
    'Give `bulkModulusPa`, `chamberVolumeCm3` and `movingMassKg` to also get the compressibility dynamics: hydraulic natural frequency, damping ratio of the orifice-damped ' +
    'chamber on the mass, and the response of the speed to opening the valve at rest (rise time to 95 %, overshoot). Pressures in Pa (1 MPa = 1e6), lengths in mm. ' +
    'A closed-form sizing aid (rigid walls, constant supply, no friction or leakage), not a simulation of the document; the load opposes the motion. Read-only.',
  params: z.object({
    boreMm: z.number().positive().describe('Cylinder bore diameter, mm.'),
    rodDiameterMm: z
      .number()
      .min(0)
      .optional()
      .describe('Rod diameter, mm (default 0 = no rod area). Needed for retraction: the annulus area is bore minus rod.'),
    supplyPressurePa: z.number().positive().describe('Constant supply (pump / accumulator) pressure, Pa gauge: 10 MPa = 1e7.'),
    orificeAreaMm2: z.number().positive().describe('Flow area of the meter-in orifice, mm².'),
    dischargeCoefficient: z.number().positive().max(1).describe('Orifice discharge coefficient Cd (0.6 to 0.7 for a sharp-edged orifice).'),
    oilDensityKgM3: z.number().positive().describe('Fluid density, kg/m³ (mineral oil about 850).'),
    loadN: z.number().min(0).describe('Force the load opposes the motion with, N (>= 0).'),
    direction: z
      .enum(['extend', 'retract'])
      .optional()
      .describe('"extend" (default): the supply drives the cap side. "retract": the annulus (needs rodDiameterMm).'),
    strokeMm: z.number().positive().optional().describe('Stroke, mm: adds the time to travel it at the steady speed.'),
    bulkModulusPa: z
      .number()
      .positive()
      .optional()
      .describe(
        'Effective bulk modulus of the oil in its chamber and hose, Pa (mineral oil in a steel line about 1e9). With chamberVolumeCm3 and movingMassKg.',
      ),
    chamberVolumeCm3: z
      .number()
      .positive()
      .optional()
      .describe('Volume of the driven chamber including hose at the working position, cm³.'),
    movingMassKg: z.number().positive().optional().describe('Mass the cylinder moves (piston, rod and load), kg.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = failer(doc, NAME);
    const direction = params.direction ?? 'extend';
    const rodMm = params.rodDiameterMm ?? 0;
    if (rodMm >= params.boreMm) return fail(`the rod (${rodMm} mm) is not smaller than the bore (${params.boreMm} mm)`);
    if (direction === 'retract' && rodMm === 0) return fail('retract drives the annulus: give rodDiameterMm');
    const spec: HydraulicSpec = {
      boreM: params.boreMm / 1000,
      rodM: rodMm / 1000,
      supplyPa: params.supplyPressurePa,
      orificeM2: params.orificeAreaMm2 * 1e-6,
      dischargeCoefficient: params.dischargeCoefficient,
      densityKgM3: params.oilDensityKgM3,
      loadN: params.loadN,
      direction,
    };
    const steady = steadyState(spec);
    const maxForce = spec.supplyPa * steady.drivenAreaM2;
    const hydraulicPower = spec.supplyPa * steady.flowM3s;
    const loadPower = spec.loadN * steady.speedMS;
    const dynamicsGiven = [params.bulkModulusPa, params.chamberVolumeCm3, params.movingMassKg].filter(
      (value) => value !== undefined,
    ).length;
    if (dynamicsGiven > 0 && dynamicsGiven < 3)
      return fail('the compressibility dynamics need bulkModulusPa, chamberVolumeCm3 and movingMassKg together');
    let chamber: ChamberReport | undefined;
    if (params.bulkModulusPa !== undefined && params.chamberVolumeCm3 !== undefined && params.movingMassKg !== undefined) {
      const model: Chamber = { bulkModulusPa: params.bulkModulusPa, volumeM3: params.chamberVolumeCm3 * 1e-6, massKg: params.movingMassKg };
      const modes = linearised(spec, model);
      const horizon = Math.max(MIN_HORIZON, modes === null ? 0 : (TRANSIENT_PERIODS * 2 * Math.PI) / modes.omega);
      const response = stepResponse(spec, model, horizon);
      chamber = {
        naturalFrequencyHz: modes === null ? null : modes.omega / (2 * Math.PI),
        dampingRatio: modes === null ? null : modes.zeta,
        riseTimeS: response.riseTimeS,
        overshoot: response.overshoot,
        finalSpeedMS: response.finalSpeedMS,
        horizonS: response.horizonS,
      };
    }
    const data = {
      direction,
      drivenAreaM2: steady.drivenAreaM2,
      boreAreaM2: circleArea(spec.boreM),
      pressurePa: steady.pressurePa,
      flowM3s: steady.flowM3s,
      speedMS: steady.speedMS,
      stalled: steady.stalled,
      maxForceN: maxForce,
      hydraulicPowerW: hydraulicPower,
      loadPowerW: loadPower,
      throttlingLossW: hydraulicPower - loadPower,
      efficiency: hydraulicPower > 0 ? loadPower / hydraulicPower : 0,
      ...(params.strokeMm !== undefined && steady.speedMS > 0 ? { strokeTimeS: params.strokeMm / 1000 / steady.speedMS } : {}),
      ...(chamber === undefined ? {} : { chamber }),
    };
    const summary = steady.stalled
      ? `${NAME}: STALLED — a load of ${spec.loadN} N needs ${(spec.loadN / steady.drivenAreaM2 / 1e6).toPrecision(4)} MPa, the supply is ${(spec.supplyPa / 1e6).toPrecision(4)} MPa (largest force ${maxForce.toPrecision(5)} N)`
      : `${NAME}: ${direction} at ${steady.speedMS.toPrecision(6)} m/s, ${(steady.pressurePa / 1e6).toPrecision(5)} MPa on ${(steady.drivenAreaM2 * 1e4).toPrecision(5)} cm², ` +
        `${(steady.flowM3s * 6e4).toPrecision(5)} L/min, ${hydraulicPower.toPrecision(5)} W in, ${loadPower.toPrecision(5)} W at the load (efficiency ${(data.efficiency * 100).toFixed(1)} %)` +
        `${chamber === undefined ? '' : `; chamber ${(chamber.naturalFrequencyHz ?? 0).toPrecision(4)} Hz, zeta ${(chamber.dampingRatio ?? 0).toPrecision(4)}`}`;
    return report(doc, summary, data);
  },
});
