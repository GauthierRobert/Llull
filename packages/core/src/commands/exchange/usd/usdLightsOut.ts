/** Lights (UsdLux) and cameras (UsdGeomCamera) of a USD export. Light intensity keeps the llull units (sun W/m2, others W): no photometric conversion. */

import type { CameraEntity, LightEntity } from '../../../model/types';
import { toDegrees } from '../../../lib/angle';
import { appendAll } from '../../../lib/appendAll';
import { hexToLinear } from '../colorSpace';
import { primBlock, usdNumber, usdTuple } from './usdText';
import { xformLines } from './usdTransform';

/** The light prim `name` of `light`: sun -> DistantLight, point -> SphereLight, spot -> SphereLight + ShapingAPI, area -> RectLight. */
export function lightBlock(name: string, light: LightEntity): string[] {
  const typeName = light.lightType === 'sun' ? 'DistantLight' : light.lightType === 'area' ? 'RectLight' : 'SphereLight';
  const apis = light.lightType === 'spot' ? ['ShapingAPI', 'ShadowAPI'] : ['ShadowAPI'];
  const body = [
    `float inputs:intensity = ${usdNumber(light.intensity)}`,
    `color3f inputs:color = ${usdTuple(hexToLinear(light.lightColor))}`,
    `bool inputs:shadow:enable = ${light.castShadows ? 'true' : 'false'}`,
  ];
  if (light.lightType === 'sun') body.push(`float inputs:angle = ${usdNumber(toDegrees(2 * light.radius))}`);
  else if (light.lightType === 'area')
    body.push(`float inputs:width = ${usdNumber(light.width ?? 1)}`, `float inputs:height = ${usdNumber(light.height ?? 1)}`);
  else {
    body.push(`float inputs:radius = ${usdNumber(light.radius)}`);
    if (light.radius === 0) body.push('bool treatAsPoint = true');
  }
  if (light.lightType === 'spot') {
    body.push(
      `float inputs:shaping:cone:angle = ${usdNumber(toDegrees((light.coneAngle ?? Math.PI / 4) / 2))}`,
      `float inputs:shaping:cone:softness = ${usdNumber(light.blend ?? 0)}`,
    );
  }
  appendAll(body, xformLines(light.position, light.rotation));
  return primBlock(typeName, name, [`prepend apiSchemas = [${apis.map((api) => `"${api}"`).join(', ')}]`], body);
}

/** The camera prim `name`: focal length / apertures in mm, focus distance in scene units, `fStop` 0 = pinhole; looks down local -Z with +Y up. */
export function cameraBlock(name: string, camera: CameraEntity): string[] {
  return primBlock(
    'Camera',
    name,
    [],
    [
      'token projection = "perspective"',
      `float focalLength = ${usdNumber(camera.focalLength)}`,
      `float horizontalAperture = ${usdNumber(camera.sensorWidth)}`,
      `float verticalAperture = ${usdNumber(camera.sensorHeight)}`,
      `float focusDistance = ${usdNumber(camera.focusDistance)}`,
      `float fStop = ${usdNumber(camera.fStop ?? 0)}`,
      `float2 clippingRange = (${usdNumber(camera.focusDistance / 1000)}, ${usdNumber(camera.focusDistance * 1000)})`,
      ...xformLines(camera.position, camera.rotation),
    ],
  );
}
