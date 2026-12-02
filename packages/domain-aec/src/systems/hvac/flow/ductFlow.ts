/**
 * Air flow in a straight duct (TR-S3P-03, HVC §5): velocity V = Q / A, velocity pressure pv = rho V^2 / 2, Re = V Dh / nu, Altshul-Tsal friction on the
 * hydraulic diameter and the Darcy gradient dp / L = f / Dh x pv.
 * @invariant pure; Q in m3/s, section in mm, results SI (m/s, Pa, Pa/m); a zero flow gives zero velocity and gradient
 */

import { altshulTsal } from '../../shared/friction';
import type { DuctSection } from '../model';
import type { AirProperties } from './air';
import { hydraulicDiameter, sectionArea } from './section';

export interface DuctFlow {
  readonly velocityMs: number;
  readonly velocityPressurePa: number;
  readonly reynolds: number;
  readonly friction: number;
  readonly gradientPaPerM: number;
}

export const velocityPressure = (air: AirProperties, velocityMs: number): number => 0.5 * air.densityKgM3 * velocityMs * velocityMs;

export function ductFlow(flowM3s: number, section: DuctSection, air: AirProperties, roughnessMm: number): DuctFlow {
  const area = sectionArea(section) * 1e-6;
  const dh = hydraulicDiameter(section) * 1e-3;
  const velocityMs = Math.abs(flowM3s) / area;
  if (!(velocityMs > 0)) return { velocityMs: 0, velocityPressurePa: 0, reynolds: 0, friction: 0, gradientPaPerM: 0 };
  const velocityPressurePa = velocityPressure(air, velocityMs);
  const reynolds = (velocityMs * dh) / air.kinematicViscosityM2s;
  const friction = altshulTsal(roughnessMm * 1e-3, dh, reynolds);
  return { velocityMs, velocityPressurePa, reynolds, friction, gradientPaPerM: (friction / dh) * velocityPressurePa };
}
