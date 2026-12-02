/**
 * The piston-side geometry of a hydraulic cylinder per circuit (PHY-23 DRV-V1): which chamber the compressible law steps, its volume and volume rate, the pressure it sees as supply, and the force
 * the oil puts on the piston along the extension direction, as `forceBaseN + forceGainM2 p` for the stepped chamber's pressure p.
 *   meter_in:  the stepped chamber is the one the supply feeds through the valve (supply ps), F = s A_driven p, s = +1 extend / -1 retract
 *   meter_out: the supply feeds its chamber directly (pressure ps, incompressible: it moves with the piston), the stepped chamber is the OTHER one discharging to tank (supply 0) through the valve,
 *              F = s (A_in ps - A_out p); the oil the supply gives is ps A_in s rate (booked as hydraulic input)
 *   regenerative (extend only): cap and annulus are one chamber at pressure p fed through the valve (supply ps): volume V_cap + V_ann, dV/dt = (A_cap - A_ann) rate = A_rod rate, F = A_rod p
 */

import type { HydraulicCylinder } from '@core/model/hydraulics';

/** What the geometry needs of a prepared cylinder (the runtime of `block.ts` extends it). */
export interface CircuitShape {
  readonly cylinder: HydraulicCylinder;
  /** m² the supply pressure acts on: the cap area (extend) or the annulus (retract). */
  readonly drivenAreaM2: number;
  /** m² of the chamber opposite the one the supply feeds. */
  readonly outletAreaM2: number;
  readonly capAreaM2: number;
  readonly strokeM: number;
  /** Volume of the chamber the supply feeds where it is smallest, m³. */
  readonly deadVolumeM3: number;
  /** Volume of the opposite chamber where it is smallest, m³. */
  readonly returnDeadVolumeM3: number;
}

export interface CircuitGeometry {
  /** Volume of the stepped chamber at the step midpoint, m³. */
  readonly volumeM3: number;
  readonly volumeRateM3s: number;
  /** Pressure the valve sees at its supply side: the supply (meter-in) or tank (meter-out), Pa. */
  readonly chamberSupplyPa: number;
  readonly forceBaseN: number;
  /** N per Pa of the stepped chamber's pressure. */
  readonly forceGainM2: number;
  /** Oil the supply pushes into / takes from the directly connected chamber, m³/s (0 for meter-in). */
  readonly directSupplyFlowM3s: number;
}

/** Geometry of the cylinder with the piston held at `held` m of its stroke moving at `rate` m/s along the extension direction (`inStroke` false: the volume is held). */
export function circuitGeometry(run: CircuitShape, held: number, rate: number, inStroke: boolean): CircuitGeometry {
  const { cylinder } = run;
  const extend = cylinder.direction === 'extend';
  const sign = extend ? 1 : -1;
  if (cylinder.circuit === 'regenerative') {
    const rodAreaM2 = run.capAreaM2 - run.outletAreaM2;
    return {
      volumeM3: run.deadVolumeM3 + run.returnDeadVolumeM3 + run.capAreaM2 * held + run.outletAreaM2 * (run.strokeM - held),
      volumeRateM3s: inStroke ? rodAreaM2 * rate : 0,
      chamberSupplyPa: cylinder.supplyPressurePa,
      forceBaseN: 0,
      forceGainM2: rodAreaM2,
      directSupplyFlowM3s: 0,
    };
  }
  if (cylinder.circuit !== 'meter_out')
    return {
      volumeM3: run.deadVolumeM3 + (extend ? run.capAreaM2 * held : run.drivenAreaM2 * (run.strokeM - held)),
      volumeRateM3s: inStroke ? sign * run.drivenAreaM2 * rate : 0,
      chamberSupplyPa: cylinder.supplyPressurePa,
      forceBaseN: 0,
      forceGainM2: sign * run.drivenAreaM2,
      directSupplyFlowM3s: 0,
    };
  return {
    volumeM3: run.returnDeadVolumeM3 + (extend ? run.outletAreaM2 * (run.strokeM - held) : run.outletAreaM2 * held),
    volumeRateM3s: inStroke ? -sign * run.outletAreaM2 * rate : 0,
    chamberSupplyPa: 0,
    forceBaseN: sign * run.drivenAreaM2 * cylinder.supplyPressurePa,
    forceGainM2: -sign * run.outletAreaM2,
    directSupplyFlowM3s: inStroke ? sign * run.drivenAreaM2 * rate : 0,
  };
}

/** The feeding chamber of a meter_out cylinder with `inletCompressibility`: a second stepped chamber, volume `deadVolume` + the travel of its piston side, rate `s A_in rate`; the force it adds is `s A_in p`. */
export function inletGeometry(
  run: CircuitShape,
  held: number,
  rate: number,
  inStroke: boolean,
): { readonly volumeM3: number; readonly volumeRateM3s: number; readonly forceGainM2: number } {
  const extend = run.cylinder.direction === 'extend';
  const sign = extend ? 1 : -1;
  return {
    volumeM3: run.deadVolumeM3 + (extend ? run.capAreaM2 * held : run.drivenAreaM2 * (run.strokeM - held)),
    volumeRateM3s: inStroke ? sign * run.drivenAreaM2 * rate : 0,
    forceGainM2: sign * run.drivenAreaM2,
  };
}
