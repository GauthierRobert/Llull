/** Size of a void or sleeve for a crossing (FR-SVC-15): service OD + 2 x insulation + 2 x clearance, and the snapshot a provision keeps of its crossing. */

import type { Vec3 } from '@core/model/vectors';
import { round } from '../../shared/numeric';
import type { Crossing } from './crossings';
import type { Provision } from './model';

const r6 = (value: number): number => round(value, 6);
const vec6 = (value: Vec3): Vec3 => [r6(value[0]), r6(value[1]), r6(value[2])];

/** The derived part of a provision for `crossing` and `clearanceMm` per side. Round: inner diameter twice; rect: width x height (along the crossing's section axes). */
export function provisionSnapshot(
  crossing: Crossing,
  clearanceMm: number,
): Pick<Provision, 'crossingKey' | 'point' | 'axis' | 'uAxis' | 'shape' | 'sizeMm' | 'sleeveLengthMm'> {
  const width = r6(2 * crossing.outerHalf[0] + 2 * clearanceMm);
  const height = crossing.shape === 'round' ? width : r6(2 * crossing.outerHalf[1] + 2 * clearanceMm);
  return {
    crossingKey: crossing.key,
    point: vec6(crossing.point),
    axis: vec6(crossing.axis),
    uAxis: vec6(crossing.u),
    shape: crossing.shape,
    sizeMm: [width, height],
    sleeveLengthMm: r6(crossing.thicknessMm),
  };
}

/** Whether two snapshots are the same to 1e-6. */
export const sameSnapshot = (a: Provision, b: Provision): boolean =>
  a.crossingKey === b.crossingKey &&
  a.shape === b.shape &&
  a.sleeveLengthMm === b.sleeveLengthMm &&
  a.sizeMm[0] === b.sizeMm[0] &&
  a.sizeMm[1] === b.sizeMm[1] &&
  a.point.every((value, index) => value === b.point[index]) &&
  a.axis.every((value, index) => value === b.axis[index]) &&
  a.uAxis.every((value, index) => value === b.uAxis[index]);
