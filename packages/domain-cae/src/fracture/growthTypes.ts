/** Result types shared by the crack-growth integrators (constant block, Wheeler, surface 2-DOF). */

export type StopReason = 'fracture' | 'net_section_yield' | 'target' | 'geometry_limit' | 'runout' | 'arrest' | 'initial_critical';

export const RUNOUT_CYCLES = 1e8;

export interface CurvePoint {
  readonly N: number;
  readonly aM: number;
  readonly KmaxMPaSqrtM: number;
  /** Half surface length [m] (surface cracks only). */
  readonly cM?: number;
}

export interface GrowthLife {
  readonly lifeBlocks: number;
  readonly lifeCycles: number;
  readonly aFinalM: number;
  readonly stopReason: StopReason;
  readonly curve: CurvePoint[];
  readonly extrapolated: boolean;
  /** Final half surface length [m] (surface cracks only). */
  readonly cFinalM?: number;
}

/** First stop of an integration in crack size a [m]. */
export interface GrowthStop {
  readonly a: number;
  readonly reason: StopReason;
}
