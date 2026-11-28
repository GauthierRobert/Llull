/** Stable refusals of the keyframe commands (RV1 RV-M8) with the one-line fix each carries. */

import { tableRejection } from '../noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  KEY_TARGET_UNKNOWN:
    'Name an existing entity id (find_entities) or group id (position / rotation only); list_keyframes shows the keyed targets.',
  KEY_PROPERTY_INVALID:
    'position / rotation: any entity or group; scale: instances; color: any entity; intensity, lightColor: lights; coneAngle: spot lights; focalLength, focusDistance, fStop: cameras.',
  KEY_VALUE_INVALID:
    'Give t >= 0 seconds and a value of the property shape: [x, y, z] (position, rotation in radians, scale > 0), "#rrggbb" (color, lightColor) or a number in range; omit value to key the current one.',
  KEY_LIMIT: 'Remove keys (remove_keyframe, clear_keyframes) before adding more.',
};

export const keyframeRejection = tableRejection(REMEDIATION);
