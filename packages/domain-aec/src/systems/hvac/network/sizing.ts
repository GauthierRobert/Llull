/**
 * Duct sizing of one run (FR-S3P-04, TR-HVC-06, §5.1): equal friction finds the round diameter whose Altshul-Tsal gradient equals the target (bisection,
 * the gradient falls monotonically with D) and rounds UP to the spec list; velocity takes D = sqrt(4 Q / (pi Vmax)) and rounds up; transport velocity (LEV,
 * grease) takes D = sqrt(4 Q / (pi Vmin)) and rounds DOWN. A rectangle / flat oval is the smallest spec section (area, then aspect) whose equivalent diameter
 * (equal friction) or area (velocity) covers the round result, within the spec aspect-ratio limit; transport picks the largest one whose area keeps V >= Vmin.
 * A lining shrinks the free section: the exact diameter is the FREE diameter (lining roughness when the row has one) and a spec (sheet) size is judged by its free section.
 * @invariant pure; mm; no size outside the spec list is ever returned
 */

import type { AirProperties } from '../flow/air';
import { freeSection, type FlowWall } from '../flow/covering';
import { ductFlow } from '../flow/ductFlow';
import { aspectRatio, equivalentDiameter, sectionArea } from '../flow/section';
import type { DuctSection, DuctShape, HvacSpec, SizingMethod } from '../model';
import { specSections } from '../route/sections';

const BISECTION_STEPS = 200;
const D_MIN_MM = 1;
const D_MAX_MM = 20000;

export interface SizingTargets {
  readonly targetPaPerM?: number | undefined;
  readonly maxVelocityMs?: number | undefined;
  readonly minVelocityMs?: number | undefined;
  readonly aspectRatioMax?: number | undefined;
}

export type SizingResult =
  | { readonly ok: true; readonly exactDiameterMm: number; readonly section: DuctSection }
  | { readonly ok: false; readonly exactDiameterMm: number; readonly reason: string };

/** Round diameter whose gradient at `flowM3s` equals `targetPaPerM`, mm. */
export function equalFrictionDiameter(flowM3s: number, targetPaPerM: number, air: AirProperties, roughnessMm: number): number {
  let [lo, hi] = [D_MIN_MM, D_MAX_MM];
  for (let k = 0; k < BISECTION_STEPS; k++) {
    const mid = 0.5 * (lo + hi);
    if (ductFlow(flowM3s, { shape: 'round', diameterMm: mid }, air, roughnessMm).gradientPaPerM > targetPaPerM) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

const areaForVelocity = (flowM3s: number, velocityMs: number): number => (flowM3s / velocityMs) * 1e6;

/** The exact round diameter the method asks for, mm, or why the targets are missing. */
function exactDiameter(
  method: SizingMethod,
  flowM3s: number,
  targets: SizingTargets,
  air: AirProperties,
  roughnessMm: number,
): number | string {
  if (method === 'equal_friction')
    return targets.targetPaPerM !== undefined && targets.targetPaPerM > 0
      ? equalFrictionDiameter(flowM3s, targets.targetPaPerM, air, roughnessMm)
      : 'equal_friction needs targetPaPerM > 0';
  const velocity = method === 'velocity' ? targets.maxVelocityMs : targets.minVelocityMs;
  if (velocity === undefined || !(velocity > 0)) return `${method} needs ${method === 'velocity' ? 'maxVelocityMs' : 'minVelocityMs'} > 0`;
  return Math.sqrt((4 * areaForVelocity(flowM3s, velocity)) / Math.PI);
}

/** Selected spec section of `shape` for `flowM3s`. */
export function sizeRun(
  method: SizingMethod,
  shape: DuctShape,
  flowM3s: number,
  targets: SizingTargets,
  air: AirProperties,
  spec: HvacSpec,
  wall: FlowWall = { liningMm: 0, roughnessMm: spec.roughnessMm },
): SizingResult | string {
  const exact = exactDiameter(method, flowM3s, targets, air, wall.roughnessMm);
  if (typeof exact === 'string') return exact;
  const aspectLimit = targets.aspectRatioMax ?? spec.aspectRatioMax;
  const candidates = specSections(spec, shape)
    .filter((section) => aspectLimit === undefined || aspectRatio(section) <= aspectLimit + 1e-9)
    .flatMap((sheet) => {
      const free = freeSection(sheet, wall.liningMm);
      return free === null ? [] : [{ sheet, free }];
    });
  const byArea = [...candidates].sort((a, b) => sectionArea(a.free) - sectionArea(b.free) || aspectRatio(a.sheet) - aspectRatio(b.sheet));
  const exactArea = (Math.PI * exact * exact) / 4;
  const covers = ({ free }: { free: DuctSection }): boolean =>
    method === 'equal_friction' ? equivalentDiameter(free) >= exact - 1e-9 : sectionArea(free) >= exactArea - 1e-6;
  const picked = (
    method === 'transport_velocity' ? [...byArea].reverse().find(({ free }) => sectionArea(free) <= exactArea + 1e-6) : byArea.find(covers)
  )?.sheet;
  return picked === undefined
    ? {
        ok: false,
        exactDiameterMm: exact,
        reason: `no ${shape} size of spec ${spec.id} ${method === 'transport_velocity' ? 'is small enough' : 'is large enough'} for ${+flowM3s.toFixed(4)} m3/s (exact ${+exact.toFixed(2)} mm${aspectLimit === undefined ? '' : `, aspect <= ${aspectLimit}`})`,
      }
    : { ok: true, exactDiameterMm: exact, section: picked };
}
