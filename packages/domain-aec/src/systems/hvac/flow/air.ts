/**
 * Air state of an HVAC system (TR-HVC-03): density and kinematic viscosity from temperature and altitude. Standard air (20 degC, 101.325 kPa:
 * rho = 1.204 kg/m3, nu = 1.516e-5 m2/s, HVC-S01, grade A) when neither is given; otherwise p = 101.325 (1 - 2.25577e-5 Z)^5.2559 kPa (ASHRAE Fundamentals
 * ch. 1, HVC-S03), rho = p / (R T) with R = 287.055 J/(kg K), mu by Sutherland's law scaled to the standard dynamic viscosity (rho_std nu_std).
 * @invariant pure; physical constants only, no design limits (TR-HVC-11)
 */

import { pow } from '@lib/pow';
import type { AirState } from '../model';

const STANDARD_DENSITY = 1.204;
const STANDARD_NU = 1.516e-5;
const STANDARD_T_K = 293.15;
const R_DRY_AIR = 287.055;
const SUTHERLAND_K = 110.4;

export interface AirProperties {
  readonly densityKgM3: number;
  readonly kinematicViscosityM2s: number;
  readonly pressureKPa: number;
  readonly temperatureC: number;
}

export const STANDARD_AIR: AirProperties = {
  densityKgM3: STANDARD_DENSITY,
  kinematicViscosityM2s: STANDARD_NU,
  pressureKPa: 101.325,
  temperatureC: 20,
};

/** Barometric pressure at altitude `z` m, kPa. */
export const pressureAtAltitudeKPa = (altitudeM: number): number => 101.325 * pow(1 - 2.25577e-5 * altitudeM, 5.2559);

/** Properties of the system air. */
export function airProperties(state: AirState): AirProperties {
  if (state.temperatureC === undefined && state.altitudeM === undefined) return STANDARD_AIR;
  const temperatureC = state.temperatureC ?? 20;
  const temperatureK = temperatureC + 273.15;
  const pressureKPa = pressureAtAltitudeKPa(state.altitudeM ?? 0);
  const densityKgM3 = (pressureKPa * 1000) / (R_DRY_AIR * temperatureK);
  const muStandard = STANDARD_DENSITY * STANDARD_NU;
  const mu = muStandard * pow(temperatureK / STANDARD_T_K, 1.5) * ((STANDARD_T_K + SUTHERLAND_K) / (temperatureK + SUTHERLAND_K));
  return { densityKgM3, kinematicViscosityM2s: mu / densityKgM3, pressureKPa, temperatureC };
}
