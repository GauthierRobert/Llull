/** Local transform of a prim from its xformOpOrder (translate, scale, rotateX/Y/Z/XYZ..., orient, transform; `!invert!` of the simple ones). Column-major Mat4 (USD's row-major matrix4d is the same 16 numbers). */

import { IDENTITY, type Mat4, fromTrs, multiply } from '../gltfMath';
import { toRadians } from '../../../lib/angle';
import { tupleOf, type ValueReader } from './usdValues';
import type { StagePrim } from './usdStage';
import type { UsdValue } from './usdaParser';

const rotationAbout = (axis: 'X' | 'Y' | 'Z', degrees: number): Mat4 => {
  const a = toRadians(degrees);
  const [c, s] = [Math.cos(a), Math.sin(a)];
  if (axis === 'X') return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  if (axis === 'Y') return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};

const transpose3 = (m: Mat4): Mat4 => [
  m[0] ?? 0,
  m[4] ?? 0,
  m[8] ?? 0,
  0,
  m[1] ?? 0,
  m[5] ?? 0,
  m[9] ?? 0,
  0,
  m[2] ?? 0,
  m[6] ?? 0,
  m[10] ?? 0,
  0,
  0,
  0,
  0,
  1,
];

/** The matrix of one op `kind` (`translate`, `rotateXYZ`, ...) with `value`, or null when the value does not fit. */
function opMatrix(kind: string, value: UsdValue | undefined): Mat4 | null {
  if (kind === 'translate') {
    const t = tupleOf(value, 3);
    return t === null ? null : fromTrs(t, [0, 0, 0, 1], [1, 1, 1]);
  }
  if (kind === 'scale') {
    const s = tupleOf(value, 3);
    return s === null ? null : fromTrs([0, 0, 0], [0, 0, 0, 1], s);
  }
  if (kind === 'transform') {
    if (!Array.isArray(value) || value.length !== 4) return null;
    const rows = (value as readonly UsdValue[]).map((row) => tupleOf(row, 4));
    return rows.some((row) => row === null) ? null : rows.flatMap((row) => row ?? []);
  }
  if (kind === 'orient') {
    const q = tupleOf(value, 4);
    return q === null ? null : fromTrs([0, 0, 0], [q[1] ?? 0, q[2] ?? 0, q[3] ?? 0, q[0] ?? 1], [1, 1, 1]);
  }
  const single = /^rotate([XYZ])$/.exec(kind);
  if (single !== null && typeof value === 'number') return rotationAbout(single[1] as 'X' | 'Y' | 'Z', value);
  const triple = /^rotate([XYZ]{3})$/.exec(kind);
  const angles = tupleOf(value, 3);
  if (triple === null || angles === null) return null;
  let m = IDENTITY;
  // the axes of the name apply in order: rotateXYZ turns about X first, then Y, then Z
  for (const axis of triple[1] ?? '') m = multiply(rotationAbout(axis as 'X' | 'Y' | 'Z', angles['XYZ'.indexOf(axis)] ?? 0), m);
  return m;
}

/** Inverse of the ops `!invert!` may name here (translate, scale, rotations, orient); null for the others. */
function inverse(kind: string, m: Mat4): Mat4 | null {
  if (kind === 'translate') return fromTrs([-(m[12] ?? 0), -(m[13] ?? 0), -(m[14] ?? 0)], [0, 0, 0, 1], [1, 1, 1]);
  if (kind === 'scale') return fromTrs([0, 0, 0], [0, 0, 0, 1], [1 / (m[0] || 1), 1 / (m[5] || 1), 1 / (m[10] || 1)]);
  return kind.startsWith('rotate') || kind === 'orient' ? transpose3(m) : null;
}

/** The local matrix of `prim` (identity without ops); an unsupported op is skipped with a USD_XFORM_UNSUPPORTED warning. */
export function localMatrix(prim: StagePrim, reader: ValueReader): Mat4 {
  const order = reader.value(prim, 'xformOpOrder');
  if (!Array.isArray(order)) return IDENTITY;
  let result = IDENTITY;
  for (const entry of order as readonly UsdValue[]) {
    if (typeof entry !== 'string') continue;
    const inverted = entry.startsWith('!invert!');
    const attribute = inverted ? entry.slice(8) : entry;
    const parts = attribute.split(':');
    const kind = parts[1] ?? '';
    if (parts[0] !== 'xformOp' || kind === 'resetXformStack!') continue;
    if (parts.length > 2) {
      reader.warn(
        'USD_XFORM_UNSUPPORTED',
        `${prim.path}: the transform op '${entry}' (a named / pivot op) is not supported and was skipped`,
      );
      continue;
    }
    const m = opMatrix(kind, reader.value(prim, attribute));
    const applied = m === null ? null : inverted ? inverse(kind, m) : m;
    if (applied === null)
      reader.warn('USD_XFORM_UNSUPPORTED', `${prim.path}: the transform op '${entry}' is not supported and was skipped`);
    else result = multiply(result, applied);
  }
  return result;
}
