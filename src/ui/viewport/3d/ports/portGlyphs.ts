// Pure helpers of the equipment port glyphs: parse the `equipment_ports` query answer, size and orient one arrow per nozzle flange face.
// The document is Z-up like the scene (no axis swap); the arrow shape points along +Y of its group, so the pose is the +Y -> direction rotation.

import type { Vec3 } from '@core/model/types';

export interface PortGlyph {
  readonly id: string;
  readonly position: Vec3;
  /** Unit vector pointing away from the equipment. */
  readonly direction: Vec3;
  readonly dn: number;
}

/** Quaternion as [x, y, z, w]. */
export type Quaternion4 = readonly [number, number, number, number];

const isVec3 = (value: unknown): value is Vec3 =>
  Array.isArray(value) && value.length === 3 && value.every((entry) => typeof entry === 'number' && Number.isFinite(entry));

/** Ports of an `equipment_ports` answer in `order`; malformed entries (no finite position / direction) are skipped. */
export function parsePortGlyphs(data: unknown): PortGlyph[] {
  if (typeof data !== 'object' || data === null) return [];
  const { ports, order } = data as { ports?: unknown; order?: unknown };
  if (typeof ports !== 'object' || ports === null || !Array.isArray(order)) return [];
  const table = ports as Record<string, Record<string, unknown> | undefined>;
  const glyphs: PortGlyph[] = [];
  for (const id of order) {
    if (typeof id !== 'string') continue;
    const port = table[id];
    if (port === undefined || !isVec3(port['position']) || !isVec3(port['direction'])) continue;
    const dn = port['dn'];
    glyphs.push({ id, position: port['position'], direction: port['direction'], dn: typeof dn === 'number' ? dn : 0 });
  }
  return glyphs;
}

const MIN_LENGTH_MM = 120;
const LENGTH_PER_DN = 1;

/** Arrow length in document units: proportional to the nozzle DN (mm), never below a legible minimum. */
export function glyphLength(dn: number, mmPerUnit: number): number {
  return Math.max(MIN_LENGTH_MM, dn * LENGTH_PER_DN) / mmPerUnit;
}

/** Shortest rotation taking +Y to the unit `direction`; the opposite direction turns about X. */
export function arrowQuaternion(direction: Vec3): Quaternion4 {
  const [dx, dy, dz] = direction;
  if (dy < -1 + 1e-9) return [1, 0, 0, 0];
  // cross(+Y, d) = (dz, 0, -dx); w = 1 + dot(+Y, d)
  const w = 1 + dy;
  const norm = Math.hypot(dz, dx, w);
  return [dz / norm, 0, -dx / norm, w / norm];
}

/**
 * Column-major 4x4 instance matrices of the port arrows, 16 floats per port: translate to the flange face, rotate +Y onto the direction,
 * scale uniformly by the arrow length (the unit arrow is 1 long, every part proportional to it).
 */
export function portArrowMatrices(ports: readonly PortGlyph[], mmPerUnit: number): Float32Array {
  const matrices = new Float32Array(ports.length * 16);
  ports.forEach((port, index) => {
    const [x, y, z, w] = arrowQuaternion(port.direction);
    const s = glyphLength(port.dn, mmPerUnit);
    const [x2, y2, z2] = [x + x, y + y, z + z];
    const [xx, xy, xz, yy, yz, zz] = [x * x2, x * y2, x * z2, y * y2, y * z2, z * z2];
    const [wx, wy, wz] = [w * x2, w * y2, w * z2];
    const [px, py, pz] = port.position;
    matrices.set(
      [
        (1 - (yy + zz)) * s,
        (xy + wz) * s,
        (xz - wy) * s,
        0,
        (xy - wz) * s,
        (1 - (xx + zz)) * s,
        (yz + wx) * s,
        0,
        (xz + wy) * s,
        (yz - wx) * s,
        (1 - (xx + yy)) * s,
        0,
        px,
        py,
        pz,
        1,
      ],
      index * 16,
    );
  });
  return matrices;
}
