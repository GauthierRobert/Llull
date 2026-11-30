/** World-space direction (end minus start, z = 0 in the line's plane) of a `line` entity, turned by the entity's own Euler rotation. */

import type { LineEntity, Vec3 } from '../model/types';
import { applyEulerXYZ } from '../lib/eulerRotation';

export function lineDirection(line: LineEntity): Vec3 {
  return applyEulerXYZ([line.end[0] - line.start[0], line.end[1] - line.start[1], 0], [0, 0, 0], line.rotation);
}
