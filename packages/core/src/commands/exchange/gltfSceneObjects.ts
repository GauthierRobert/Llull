/** glTF lights (KHR_lights_punctual) and cameras of a node as llull light / camera entity fields (RV-M2 kinds). Photometric: candela and lux / 683 -> W/m2, W. */

import type { CameraFields, LightFields } from '../../model/sceneKinds';
import type { Vec3 } from '../../model/types';
import { type Json, listAt, recordAt } from './gltfJson';
import { IMPORT_SENSOR_HEIGHT, LUMENS_PER_WATT } from './sceneObjects';
import { type Mat4, decompose } from './gltfMath';
import { linearHex } from './colorSpace';
import type { MaterialWarning, PlannedObject } from './importPlan';
import { isFiniteNumber } from '../../lib/isFiniteNumber';
import { isRecord } from '../../lib/isRecord';

const KHR_LIGHTS = 'KHR_lights_punctual';

/** Position and Euler XYZ of `world` (a sheared / mirrored / degenerate matrix keeps only the translation). */
function placement(world: Mat4): { position: Vec3; rotation: Vec3 } {
  const placed = decompose(world);
  if (typeof placed === 'string') return { position: [world[12] ?? 0, world[13] ?? 0, world[14] ?? 0], rotation: [0, 0, 0] };
  return { position: placed.position, rotation: placed.rotation };
}

function lightFields(light: Json, where: string, warnings: MaterialWarning[]): LightFields | null {
  const color =
    Array.isArray(light['color']) && light['color'].length === 3 && light['color'].every(isFiniteNumber)
      ? (light['color'] as number[])
      : [1, 1, 1];
  const lightColor = linearHex(color[0] ?? 1, color[1] ?? 1, color[2] ?? 1);
  const intensity = isFiniteNumber(light['intensity']) && light['intensity'] >= 0 ? light['intensity'] : 1;
  const base = { intensity, lightColor, radius: 0, castShadows: true };
  switch (light['type']) {
    case 'directional':
      return { ...base, lightType: 'sun', intensity: intensity / LUMENS_PER_WATT };
    case 'point':
      return { ...base, lightType: 'point', intensity: (intensity * 4 * Math.PI) / LUMENS_PER_WATT };
    case 'spot': {
      const spot = recordAt(light, 'spot', where) ?? {};
      const outer =
        isFiniteNumber(spot['outerConeAngle']) && spot['outerConeAngle'] > 0 ? Math.min(spot['outerConeAngle'], Math.PI / 4) : Math.PI / 4;
      const inner = isFiniteNumber(spot['innerConeAngle']) ? Math.max(0, Math.min(spot['innerConeAngle'], outer)) : 0;
      return {
        ...base,
        lightType: 'spot',
        intensity: (intensity * 4 * Math.PI) / LUMENS_PER_WATT,
        coneAngle: 2 * outer,
        blend: 1 - inner / outer,
      };
    }
    default:
      warnings.push({ code: 'GLTF_OBJECT_SKIPPED', message: `${where}: light type ${JSON.stringify(light['type'])} is not imported` });
      return null;
  }
}

function cameraFields(camera: Json, where: string, warnings: MaterialWarning[], focusDistance: number): CameraFields | null {
  const perspective = recordAt(camera, 'perspective', where);
  const yfov = perspective?.['yfov'];
  if (camera['type'] !== 'perspective' || perspective === undefined || !isFiniteNumber(yfov) || yfov <= 0 || yfov >= Math.PI) {
    warnings.push({ code: 'GLTF_OBJECT_SKIPPED', message: `${where}: only perspective cameras are imported` });
    return null;
  }
  const aspect = isFiniteNumber(perspective['aspectRatio']) && perspective['aspectRatio'] > 0 ? perspective['aspectRatio'] : 1.5;
  return {
    focalLength: IMPORT_SENSOR_HEIGHT / (2 * Math.tan(yfov / 2)),
    sensorWidth: IMPORT_SENSOR_HEIGHT * aspect,
    sensorHeight: IMPORT_SENSOR_HEIGHT,
    focusDistance,
  };
}

/** The light or camera `node` carries (placed by `world`), or null; unusable ones add a GLTF_OBJECT_SKIPPED warning. */
export function objectOfNode(json: Json, node: Json, world: Mat4, where: string, warnings: MaterialWarning[]): PlannedObject | null {
  const name = typeof node['name'] === 'string' && node['name'] !== '' ? node['name'] : undefined;
  const lightRef = recordAt(recordAt(node, 'extensions', where) ?? {}, KHR_LIGHTS, `${where}.extensions`)?.['light'];
  if (lightRef !== undefined) {
    const lights = listAt(recordAt(recordAt(json, 'extensions', 'glTF') ?? {}, KHR_LIGHTS, 'glTF.extensions') ?? {}, 'lights', KHR_LIGHTS);
    const light = typeof lightRef === 'number' ? lights[lightRef] : undefined;
    if (!isRecord(light)) {
      warnings.push({ code: 'GLTF_OBJECT_SKIPPED', message: `${where}: light ${JSON.stringify(lightRef)} does not exist` });
      return null;
    }
    const fields = lightFields(light, `${where} light`, warnings);
    return fields === null
      ? null
      : { kind: 'light', name: name ?? (typeof light['name'] === 'string' ? light['name'] : undefined), fields, ...placement(world) };
  }
  if (node['camera'] === undefined) return null;
  const cameras = listAt(json, 'cameras', 'glTF');
  const camera = typeof node['camera'] === 'number' ? cameras[node['camera']] : undefined;
  if (!isRecord(camera)) {
    warnings.push({ code: 'GLTF_OBJECT_SKIPPED', message: `${where}: camera ${JSON.stringify(node['camera'])} does not exist` });
    return null;
  }
  const fields = cameraFields(camera, `${where} camera`, warnings, 10);
  return fields === null
    ? null
    : { kind: 'camera', name: name ?? (typeof camera['name'] === 'string' ? camera['name'] : undefined), fields, ...placement(world) };
}
