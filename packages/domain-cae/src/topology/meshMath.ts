/** Typed reads of flat coordinate arrays (an absent element of a `noUncheckedIndexedAccess` read is the additive identity 0). */

import type { Vec3 } from '@core/model/vectors';

export const get = (values: ArrayLike<number>, index: number): number => values[index] ?? 0;

/** Point `index` of a flat x y z array. */
export const pointAt = (values: ArrayLike<number>, index: number): Vec3 => [
  get(values, 3 * index),
  get(values, 3 * index + 1),
  get(values, 3 * index + 2),
];
