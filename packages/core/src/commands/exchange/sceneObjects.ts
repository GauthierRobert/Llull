/** Light and camera entities built by the exchange importers (glTF KHR_lights_punctual / cameras, USD UsdLux / UsdGeomCamera): same shapes as add_light / add_camera. */

import type { CameraEntity, LightEntity, Vec3 } from '../../model/types';
import { DEFAULT_LAYER_ID } from '../../model/types';
import type { CameraFields, LightFields } from '../../model/sceneKinds';
import { cameraFieldsProblem, lightFieldsProblem } from '../scene/validate';

const CAMERA_COLOR = '#9aa4b2';
/** Sensor height of imported cameras, mm (the 36 x 24 full-frame default of add_camera). */
export const IMPORT_SENSOR_HEIGHT = 24;
/** Lumens per watt of the photometric conversions (683 lm/W at 555 nm). */
export const LUMENS_PER_WATT = 683;

/** The light entity, or null when its fields are invalid. */
export function lightEntity(id: string, fields: LightFields, position: Vec3, rotation: Vec3, name: string | undefined): LightEntity | null {
  if (lightFieldsProblem({ ...fields }) !== null) return null;
  return {
    id,
    kind: 'light',
    ...fields,
    position,
    rotation,
    layerId: DEFAULT_LAYER_ID,
    color: fields.lightColor,
    ...(name !== undefined && name !== '' ? { name } : {}),
  };
}

/** The camera entity, or null when its fields are invalid. */
export function cameraEntity(
  id: string,
  fields: CameraFields,
  position: Vec3,
  rotation: Vec3,
  name: string | undefined,
): CameraEntity | null {
  if (cameraFieldsProblem({ ...fields }) !== null) return null;
  return {
    id,
    kind: 'camera',
    ...fields,
    position,
    rotation,
    layerId: DEFAULT_LAYER_ID,
    color: CAMERA_COLOR,
    ...(name !== undefined && name !== '' ? { name } : {}),
  };
}
