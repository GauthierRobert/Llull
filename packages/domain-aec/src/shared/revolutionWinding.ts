/**
 * Winding of a revolution profile: the shared tessellation (viewport, STL, 3MF, glTF) builds one quad [A_i, A_j, B_j, B_i] per profile edge
 * with the sweep turning counter-clockwise, so the faces point outward only when the (radial, axial) profile runs clockwise.
 */

import type { Vec2 } from '@core/model/vectors';

/** The profile in the winding whose tessellation faces outward (clockwise in (radial, axial)); an already clockwise profile is returned as is. */
export function outwardProfile<T extends readonly [number, number] = Vec2>(profile: ReadonlyArray<T>): T[] {
  let twiceArea = 0;
  profile.forEach((point, index) => {
    const next = profile[(index + 1) % profile.length] as T;
    twiceArea += point[0] * next[1] - next[0] * point[1];
  });
  return twiceArea > 0 ? [...profile].reverse() : [...profile];
}
