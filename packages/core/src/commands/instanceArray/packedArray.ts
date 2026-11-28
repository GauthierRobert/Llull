/** The record of one packed instance array from its transform table: the encoding shared by add_instance_array and scatter_on_surface. */

import { INSTANCE_STRIDE, type InstanceArray } from '../../model/instanceArray';
import type { Vec3 } from '../../model/vectors';
import { float64ToBase64 } from '../../lib/float64Base64';
import { nextId } from '../../lib/id';

export interface PackedArrayInput {
  readonly name: string;
  readonly componentId: string;
  readonly layerId: string;
  readonly color: string;
  readonly materialId?: string | undefined;
  readonly scale?: Vec3 | undefined;
  /** `count x INSTANCE_STRIDE` finite float64: position x y z, Euler XYZ rotation rx ry rz per member. */
  readonly table: Float64Array;
}

/** A new array record with a step-scoped `arr-` id. @invariant `count = table.length / INSTANCE_STRIDE`; the caller has checked the table is finite */
export function packedInstanceArray(input: PackedArrayInput): InstanceArray {
  return {
    id: nextId('arr'),
    name: input.name,
    componentId: input.componentId,
    layerId: input.layerId,
    color: input.color,
    ...(input.materialId !== undefined ? { materialId: input.materialId } : {}),
    ...(input.scale !== undefined ? { scale: input.scale } : {}),
    count: input.table.length / INSTANCE_STRIDE,
    encoding: 'f64le-base64',
    transforms: float64ToBase64(input.table),
  };
}
