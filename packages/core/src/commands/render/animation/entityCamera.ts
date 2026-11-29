/** The camera entity of render_animation (`camera.cameraId`, RV1 RV-M8): its pose and lens in one frame's document as a perspective viewpoint camera. */

import type { CadDocument, CameraEntity } from '../../../model/types';
import type { ViewpointCamera } from '../../../model/review';
import { cameraVerticalFov } from '../../../model/sceneKinds';
import { aimDirection, upDirection } from '../../../lib/lookAt';
import { toDegrees } from '../../../lib/angle';
import { cameraFieldsProblem } from '../../scene/validate';
import { own, refusal, type SourceRefusal } from './types';

/** The camera entity `id` of `doc`, or the refusal (MOV_UNKNOWN_ID missing, MOV_CAMERA_INVALID not a camera or invalid fields). */
export function cameraEntityOf(doc: CadDocument, id: string): CameraEntity | SourceRefusal {
  const entity = own(doc.entities, id);
  if (entity === undefined) return refusal('MOV_UNKNOWN_ID', `camera: no entity '${id}' (add_camera)`, [id]);
  if (entity.kind !== 'camera') return refusal('MOV_CAMERA_INVALID', `camera: entity '${id}' is kind '${entity.kind}', not a camera`, [id]);
  const problem = cameraFieldsProblem({ ...entity });
  return problem === null ? entity : refusal('MOV_CAMERA_INVALID', `camera '${id}': ${problem}`, [id]);
}

/** Perspective camera of `entity`: its position, aim, up and the vertical field of view of its sensor / focal length. */
export function viewpointCameraOf(entity: CameraEntity): ViewpointCamera {
  return {
    projection: 'perspective',
    eye: entity.position,
    direction: aimDirection(entity.rotation),
    up: upDirection(entity.rotation),
    fovDeg: toDegrees(cameraVerticalFov(entity)),
  };
}
