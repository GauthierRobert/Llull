/** Types of the group footing design (design_group_footings). Lengths mm, loads kN, pressures kPa. */

export interface GroupColumn {
  readonly id: string;
  readonly mark: string;
  /** Position relative to the pad centre, mm. */
  readonly x: number;
  readonly y: number;
  /** Footprint, mm. */
  readonly faceX: number;
  readonly faceY: number;
  /** Factored (1.35 G + 1.5 Q) and characteristic (G + Q) axial force at the column foot, kN, with the columns stacked on it. */
  readonly ultimate: number;
  readonly service: number;
}

export interface PadPlan {
  readonly width: number;
  readonly length: number;
  readonly thickness: number;
}

export interface BearingResult {
  readonly normal: number;
  /** Resultant eccentricity from the pad centre, mm. */
  readonly ex: number;
  readonly ey: number;
  /** e_x / B + e_y / L <= 1/6: the resultant is inside the kern (the whole base is in compression). */
  readonly withinKern: boolean;
  /** An eccentricity beyond one third of the side (EN 1997-1 6.5.4) or no net compression: the pad is refused. */
  readonly beyondThird: boolean;
  /** Pressure under the effective area, N / (B' L'): infinite when refused. */
  readonly qMax: number;
  /** Linear minimum pressure inside the kern, else 0. */
  readonly qMin: number;
}

export interface BarLayer {
  readonly diameter: number;
  readonly spacing: number;
  readonly asProvided: number;
}

/** The pad as a beam along the column line on a uniform ULS soil pressure (linear for an eccentric resultant). */
export interface BeamResult {
  readonly axis: 'x' | 'y';
  /** Largest bending moments per metre of pad width, kN.m/m: sagging (tension at the bottom, overhangs) and hogging (tension at the top, between columns). */
  readonly sagging: number;
  readonly hogging: number;
  /** Largest shear per metre of width at d from a column face, kN/m, and its utilisation against vRd,c. */
  readonly shear: number;
  readonly shearUtilisation: number;
  readonly bottom: BarLayer;
  /** Top bars along the column line; null when there is no hogging. */
  readonly top: BarLayer | null;
}

export interface MatResult {
  readonly diameter: number;
  readonly spacing: number;
  readonly asRequired: number;
  readonly asProvided: number;
  readonly shear: number;
  /** Group punching (the column group as one stiff column) and the worst single column. */
  readonly groupPunching: number;
  readonly columnPunching: number;
  readonly worstColumn: string;
  readonly combination: string;
  /** Present for two or more columns: the strip design between and beyond them. */
  readonly beam: BeamResult | null;
}
