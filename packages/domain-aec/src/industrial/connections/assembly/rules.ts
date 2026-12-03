/**
 * Detailing rule table of the assembly connections (FR-S3P-48): plate, angle, bolt and weld sizes from the sections they join, and the cope (cutback) of a supported beam whose top
 * is flush with its support. Indicative detailing defaults of llull (M20 bolts, 70 mm pitch, 10 mm clip angles): NOT a connection design check and unverified against a code.
 * @invariant pure and deterministic; mm in, mm / kg out; steel density 7850 kg/m3
 */

import type { SteelProfile } from '../../../steel/profiles';
import type { ConnectionDetail, ConnectionKind, CopeCut } from './model';

export const DEFAULT_BOLT_DIAMETER_MM = 20;
const PITCH_MM = 70;
const END_DISTANCE_MM = 30;
const STEEL_KG_PER_MM3 = 7850 / 1e9;
const COPE_CLEARANCE_MM = 15;
/** A supported beam top within this of its support top is flush (cope needed), mm. */
export const FLUSH_TOLERANCE_MM = 15;

const round10 = (value: number): number => Math.round(value / 10) * 10;
const boltRows = (height: number): number => Math.max(2, Math.floor((height - 2 * END_DISTANCE_MM) / PITCH_MM) + 1);
const isOpen = (profile: SteelProfile): boolean => profile.shape === 'I' || profile.shape === 'U';

/** The cope of `supported` (an I section) at a flush connection to `support`, or null when either is not an I section. */
export function copeFor(supported: SteelProfile, support: SteelProfile): CopeCut | null {
  if (supported.shape !== 'I' || support.shape !== 'I') return null;
  return { depthMm: support.tf + COPE_CLEARANCE_MM, lengthMm: round10((support.b - support.tw) / 2 + COPE_CLEARANCE_MM) };
}

/** Mass the cope removes from `supported`, kg: the flange over the cope length and the web below it to the cope depth. */
export function copeRemovedKg(supported: SteelProfile, cope: CopeCut): number {
  const flange = supported.b * Math.min(cope.depthMm, supported.tf);
  const web = Math.max(0, cope.depthMm - supported.tf) * supported.tw;
  return (flange + web) * cope.lengthMm * STEEL_KG_PER_MM3;
}

/** Sizes and quantities of a connection of `kind` between `supported` and `support`. `kind` frame has no plates. */
export function sizeConnection(
  kind: Exclude<ConnectionKind, 'frame'>,
  supported: SteelProfile,
  boltDiameterMm: number,
  cope: CopeCut | null,
): ConnectionDetail {
  const removed = cope === null ? 0 : copeRemovedKg(supported, cope);
  switch (kind) {
    case 'shear_clip': {
      const leg = supported.h <= 300 ? 90 : 100;
      const thickness = 10;
      const length = Math.max(80, round10(0.6 * supported.h));
      const rows = boltRows(length);
      return {
        angleLegMm: leg,
        angleThicknessMm: thickness,
        lengthMm: length,
        boltCount: 3 * rows,
        boltDiameterMm,
        weldLengthMm: 0,
        massKg: 2 * thickness * (2 * leg - thickness) * length * STEEL_KG_PER_MM3,
        copeRemovedKg: removed,
      };
    }
    case 'fin_plate': {
      const thickness = Math.max(10, 2 * Math.ceil((supported.tw + 2) / 2));
      const height = Math.max(100, round10(0.6 * supported.h));
      const width = 120;
      return {
        plateThicknessMm: thickness,
        plateWidthMm: width,
        plateHeightMm: height,
        boltCount: boltRows(height),
        boltDiameterMm,
        weldLengthMm: 2 * height,
        massKg: thickness * width * height * STEEL_KG_PER_MM3,
        copeRemovedKg: removed,
      };
    }
    case 'gusset': {
      const thickness = Math.max(12, Math.ceil(supported.tf));
      const side = 300;
      return {
        plateThicknessMm: thickness,
        plateWidthMm: side,
        plateHeightMm: side,
        boltCount: 6,
        boltDiameterMm,
        weldLengthMm: 2 * side,
        massKg: 0.5 * side * side * thickness * STEEL_KG_PER_MM3,
        copeRemovedKg: 0,
      };
    }
    case 'splice': {
      const length = 400;
      const mass = isOpen(supported)
        ? (2 * supported.b * supported.tf * length + 2 * Math.max(0, supported.h - 2 * supported.tf - 20) * supported.tw * 300) *
          STEEL_KG_PER_MM3
        : supported.perimeter * supported.tw * length * STEEL_KG_PER_MM3;
      return {
        plateThicknessMm: Math.max(supported.tf, supported.tw),
        lengthMm: length,
        boltCount: isOpen(supported) ? 24 : 16,
        boltDiameterMm,
        weldLengthMm: 0,
        massKg: mass,
        copeRemovedKg: 0,
      };
    }
  }
}
