/**
 * EXT_mesh_gpu_instancing data: per-instance translation / rotation / scale of one bucket (a mesh drawn N times by one glTF node), packed
 * as the extension's float accessors. Rotation is the quaternion of an intrinsic Euler XYZ rotation (M = Rx · Ry · Rz, as the model uses);
 * the instance matrix composes as T · R · S.
 */

import type { Vec3 } from '../../model/types';
import { appendAll } from '../../lib/appendAll';

export const GPU_INSTANCING_EXTENSION = 'EXT_mesh_gpu_instancing';

type Quat = readonly [number, number, number, number];

/** Hamilton product a · b of quaternions [x, y, z, w] (b applies first). */
function mulQuat([ax, ay, az, aw]: Quat, [bx, by, bz, bw]: Quat): Quat {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Quaternion [x, y, z, w] of the intrinsic Euler XYZ rotation `euler` (radians): q = qx · qy · qz. */
export function quaternionFromEulerXYZ([rx, ry, rz]: Vec3): Quat {
  const [sx, cx, sy, cy, sz, cz] = [rx, ry, rz].flatMap((angle) => [Math.sin(angle / 2), Math.cos(angle / 2)]) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return mulQuat(mulQuat([sx, 0, 0, cx], [0, sy, 0, cy]), [0, 0, sz, cz]);
}

/** Rotation of the frame change llull Z-up -> glTF Y-up, (x, y, z) -> (x, z, -y): -90 degrees about X. */
const Z_UP_TO_Y_UP: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const Z_UP_TO_Y_UP_INVERSE: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/** Packed accessor data of one bucket: TRANSLATION always, ROTATION / SCALE only when some instance is not the identity there. */
export interface PackedInstances {
  readonly count: number;
  readonly TRANSLATION: Float32Array;
  readonly ROTATION?: Float32Array;
  readonly SCALE?: Float32Array;
}

/** Collects the instances of one bucket in order. */
export class InstanceTransforms {
  private readonly translation: number[] = [];
  private readonly rotation: number[] = [];
  private readonly scale: number[] = [];
  private rotated = false;
  private scaled = false;

  get count(): number {
    return this.translation.length / 3;
  }

  add(position: Vec3, euler: Vec3, scale?: Vec3): void {
    this.translation.push(position[0], position[1], position[2]);
    const isIdentityRotation = euler[0] === 0 && euler[1] === 0 && euler[2] === 0;
    appendAll(this.rotation, isIdentityRotation ? [0, 0, 0, 1] : quaternionFromEulerXYZ(euler));
    this.rotated ||= !isIdentityRotation;
    const [sx, sy, sz] = scale ?? [1, 1, 1];
    this.scale.push(sx, sy, sz);
    this.scaled ||= sx !== 1 || sy !== 1 || sz !== 1;
  }

  /**
   * Accessor data in the glTF frame (Y-up, metres): translations map (x, y, z) -> (x, z, -y) * `metresPerUnit`, rotations are conjugated by that
   * axis change, per-axis scales swap y and z (the model's y axis is the glTF z axis).
   */
  packed(metresPerUnit = 1): PackedInstances {
    const translation: number[] = [];
    for (let i = 0; i < this.translation.length; i += 3)
      translation.push(
        (this.translation[i] ?? 0) * metresPerUnit,
        (this.translation[i + 2] ?? 0) * metresPerUnit,
        -(this.translation[i + 1] ?? 0) * metresPerUnit,
      );
    const rotation: number[] = [];
    for (let i = 0; i < this.rotation.length; i += 4) {
      const q: Quat = [this.rotation[i] ?? 0, this.rotation[i + 1] ?? 0, this.rotation[i + 2] ?? 0, this.rotation[i + 3] ?? 1];
      appendAll(rotation, mulQuat(mulQuat(Z_UP_TO_Y_UP, q), Z_UP_TO_Y_UP_INVERSE));
    }
    const scale: number[] = [];
    for (let i = 0; i < this.scale.length; i += 3) scale.push(this.scale[i] ?? 1, this.scale[i + 2] ?? 1, this.scale[i + 1] ?? 1);
    return {
      count: this.count,
      TRANSLATION: Float32Array.from(translation),
      ...(this.rotated ? { ROTATION: Float32Array.from(rotation) } : {}),
      ...(this.scaled ? { SCALE: Float32Array.from(scale) } : {}),
    };
  }
}
