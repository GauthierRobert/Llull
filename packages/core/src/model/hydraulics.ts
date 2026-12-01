/**
 * Hydraulic cylinder as document data (PHY-23 DRV-V1, FR-DRV-07): a double-acting cylinder on a prismatic joint behind a meter-in valve. The supply feeds one
 * chamber through the valve orifice (the cap chamber to extend, the annulus to retract); the other chamber is open to tank (gauge pressure 0). The chamber
 * pressure is the state of the actuator block of `simulate_motion`. SI except where a field name carries its unit (mm, mm², cm³).
 */

import type { ParameterSource } from './drives';

/** Valve command: a stored profile of quantity 'opening' (spool opening 0..1 against time) or a constant opening. */
export type HydraulicValve = { readonly profile: string } | { readonly opening: number };

/** Relief valve on the driven chamber (to tank): closed below `crackingPressurePa`, above it a linear flow `flowLpmPerMPa (p - crackingPressurePa)`. */
interface HydraulicRelief {
  /** Gauge pressure at which the valve starts to pass oil, Pa (> 0). */
  readonly crackingPressurePa: number;
  /** Slope of the flow above the cracking pressure, L/min per MPa (> 0). */
  readonly flowLpmPerMPa: number;
}

/** Check valve in series with the valve at the supply: oil flows into the cylinder only, from a supply pressure above the chamber pressure by `crackingPressurePa`. */
interface HydraulicSupplyCheck {
  /** Pressure drop the check takes while it passes flow, Pa (>= 0). */
  readonly crackingPressurePa: number;
}

export interface HydraulicCylinder {
  readonly id: string;
  /** Prismatic dynamics joint the piston moves along. */
  readonly joint: string;
  readonly boreMm: number;
  /** Rod diameter, mm (0 < rod < bore): the annulus area is bore minus rod. */
  readonly rodDiameterMm: number;
  readonly strokeMm: number;
  /** Piston extension at t = 0, mm, in 0..strokeMm. */
  readonly initialExtensionMm: number;
  /** Which way along the joint axis the rod extends. */
  readonly extendsAlong: 'positive' | 'negative';
  /** Chamber the supply feeds: the cap side (the piston extends) or the annulus (it retracts). */
  readonly direction: 'extend' | 'retract';
  /** Constant supply (pump / accumulator) pressure, Pa gauge. */
  readonly supplyPressurePa: number;
  /** Fully open flow area of the meter-in valve, mm². */
  readonly orificeAreaMm2: number;
  readonly dischargeCoefficient: number;
  readonly oilDensityKgM3: number;
  /** Effective bulk modulus of oil + line, Pa. */
  readonly bulkModulusPa: number;
  /** Volume of the driven chamber (hose included) when the piston sits at the end where that chamber is smallest, cm³. */
  readonly deadVolumeCm3: number;
  readonly valve: HydraulicValve;
  /** Chamber pressure at t = 0, Pa gauge (absent = tank pressure, 0). */
  readonly initialPressurePa?: number;
  /**
   * Laminar leakage of the driven chamber to tank (external leakage; leakage across the piston is `pistonSealLeakageLpmPerMPa`), L/min per MPa of chamber gauge pressure:
   * Q_leak = C_leak p (absent = 0, no leakage). The loss C_leak p² is booked in the ledger.
   */
  readonly leakageLpmPerMPa?: number;
  /**
   * Laminar piston-seal leakage between the two chambers, L/min per MPa of the pressure difference: Q = G (p_chamber - p_other). meter_in: the other chamber is at tank
   * (the same law as external leakage, booked apart: do not count one leak in both); meter_out: the other chamber is the supply side, at `supplyPressurePa`. Not for 'regenerative' (one joined chamber). Absent = 0.
   */
  readonly pistonSealLeakageLpmPerMPa?: number;
  /**
   * meter_out only: the feeding chamber is a second pressure state (volume `deadVolumeCm3` + its travel, bulk modulus `bulkModulusPa`) fed from the supply through an orifice
   * (`inletOrificeAreaMm2`, default `orificeAreaMm2`, fully open, same Cd and density) instead of being held at `supplyPressurePa`; the chambers are coupled through the piston and the seal.
   * The feeding chamber starts at `supplyPressurePa`. Absent / false = the feeding chamber stays at the supply (the earlier result bit for bit). `supplyCheckValve` and `pumpFlowLimitLpm` act on that inlet and need it on meter_out.
   */
  readonly inletCompressibility?: boolean;
  /** Flow area of the supply-to-feeding-chamber orifice when `inletCompressibility`, mm² (> 0; absent = `orificeAreaMm2`). */
  readonly inletOrificeAreaMm2?: number;
  /** Check valve at the supply (meter_in / regenerative, or meter_out with `inletCompressibility`): no oil flows from the cylinder back to the supply (absent = an overrunning load drives oil back through the valve). */
  readonly supplyCheckValve?: HydraulicSupplyCheck;
  /** Pump flow limit, L/min (> 0; meter_in / regenerative, or meter_out with `inletCompressibility`): a fixed-displacement pump with a relief at `supplyPressurePa`, so the flow into the cylinder is at most this (absent = unlimited supply). */
  readonly pumpFlowLimitLpm?: number;
  /** Relief valve of the driven chamber to tank (absent = none: the pressure is limited by the supply and the load only). */
  readonly reliefValve?: HydraulicRelief;
  /**
   * 'meter_in' (default): the valve is between the supply and the chamber the supply feeds, the other chamber is open to tank. 'meter_out': the supply is connected to the
   * feeding chamber directly (it stays at `supplyPressurePa`) and the valve is on the return line of the OTHER chamber, which discharges to tank through it: its pressure is
   * the state, rises with an overrunning load and holds it. `initialPressurePa`, leakage and the relief valve then belong to that outlet chamber.
   * 'regenerative' (direction 'extend' only): the annulus is connected to the cap side, so both chambers share one pressure p and the valve feeds their sum: F = p (A_cap - A_annulus) = p A_rod,
   * the extension speed is Q / A_rod. `returnDeadVolumeCm3` is then the annulus volume at full extension.
   */
  readonly circuit?: 'meter_in' | 'meter_out' | 'regenerative';
  /** Volume of the chamber opposite the one the supply feeds (hose included) where it is smallest, cm³: required by 'meter_out' and 'regenerative' (no default), unused by 'meter_in'. */
  readonly returnDeadVolumeCm3?: number;
  readonly source?: ParameterSource;
}
