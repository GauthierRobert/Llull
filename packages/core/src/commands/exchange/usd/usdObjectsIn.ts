/** UsdLux lights and UsdGeomCamera prims as light / camera entity fields (the reader of `usdLightsOut`). */

import type { CameraFields, LightFields } from '../../../model/sceneKinds';
import { toRadians } from '../../../lib/angle';
import { pow } from '../../../lib/pow';
import { linearHex } from '../colorSpace';
import type { StagePrim } from './usdStage';
import { type ValueReader } from './usdValues';

const LIGHT_TYPES = new Set(['DistantLight', 'SphereLight', 'RectLight', 'DiskLight']);

export const isLightPrim = (prim: StagePrim): boolean => LIGHT_TYPES.has(prim.typeName);

/** Light fields (intensity x 2^exposure, the llull units kept), or null for a type llull has no light for. */
export function lightFieldsOf(prim: StagePrim, reader: ValueReader): LightFields | null {
  const intensity = (reader.number(prim, 'inputs:intensity') ?? 1) * pow(2, reader.number(prim, 'inputs:exposure') ?? 0);
  const color = reader.tuple(prim, 'inputs:color', 3) ?? [1, 1, 1];
  const base = {
    intensity: Math.max(0, intensity),
    lightColor: linearHex(color[0] ?? 1, color[1] ?? 1, color[2] ?? 1),
    castShadows: reader.value(prim, 'inputs:shadow:enable') !== false,
  };
  if (prim.typeName === 'DistantLight')
    return { ...base, lightType: 'sun', radius: Math.max(0, toRadians((reader.number(prim, 'inputs:angle') ?? 0.53) / 2)) };
  if (prim.typeName === 'RectLight' || prim.typeName === 'DiskLight') {
    const width = reader.number(prim, 'inputs:width') ?? 2 * (reader.number(prim, 'inputs:radius') ?? 0.5);
    const height = reader.number(prim, 'inputs:height') ?? width;
    return { ...base, lightType: 'area', radius: 0, width: width > 0 ? width : 1, height: height > 0 ? height : 1 };
  }
  const radius = Math.max(0, reader.number(prim, 'inputs:radius') ?? 0.5);
  const cone = reader.number(prim, 'inputs:shaping:cone:angle');
  if (cone === undefined || cone <= 0 || cone >= 90) return { ...base, lightType: 'point', radius };
  const softness = reader.number(prim, 'inputs:shaping:cone:softness') ?? 0;
  return {
    ...base,
    lightType: 'spot',
    radius,
    coneAngle: Math.min(Math.PI / 2, 2 * toRadians(cone)),
    blend: Math.max(0, Math.min(1, softness)),
  };
}

/** Camera fields of a perspective UsdGeomCamera, or null for an orthographic one. */
export function cameraFieldsOf(prim: StagePrim, reader: ValueReader): CameraFields | null {
  if (reader.string(prim, 'projection') === 'orthographic') return null;
  const focalLength = reader.number(prim, 'focalLength') ?? 50;
  const sensorWidth = reader.number(prim, 'horizontalAperture') ?? 20.955;
  const sensorHeight = reader.number(prim, 'verticalAperture') ?? 15.2908;
  const focusDistance = reader.number(prim, 'focusDistance') ?? 0;
  const fStop = reader.number(prim, 'fStop') ?? 0;
  return { focalLength, sensorWidth, sensorHeight, focusDistance: focusDistance > 0 ? focusDistance : 10, ...(fStop > 0 ? { fStop } : {}) };
}
