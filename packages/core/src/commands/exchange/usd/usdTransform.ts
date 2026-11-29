/** Transform ops of an entity / instance as usda lines: translate, rotateZYX (llull's Euler XYZ, M = Rx · Ry · Rz, applies Z first), scale. */

import type { Vec3 } from '../../../model/types';
import { toDegrees } from '../../../lib/angle';
import { usdTuple } from './usdText';

const isZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;

/** The op attributes and `xformOpOrder` of a placement; no lines for the identity. `scale` omitted = 1. */
export function xformLines(position: Vec3, rotation: Vec3, scale?: Vec3): string[] {
  const lines: string[] = [];
  const order: string[] = [];
  if (!isZero(position)) {
    lines.push(`double3 xformOp:translate = ${usdTuple(position)}`);
    order.push('"xformOp:translate"');
  }
  if (!isZero(rotation)) {
    lines.push(`double3 xformOp:rotateZYX = ${usdTuple([toDegrees(rotation[0]), toDegrees(rotation[1]), toDegrees(rotation[2])])}`);
    order.push('"xformOp:rotateZYX"');
  }
  if (scale !== undefined && !(scale[0] === 1 && scale[1] === 1 && scale[2] === 1)) {
    lines.push(`double3 xformOp:scale = ${usdTuple(scale)}`);
    order.push('"xformOp:scale"');
  }
  if (order.length > 0) lines.push(`uniform token[] xformOpOrder = [${order.join(', ')}]`);
  return lines;
}
