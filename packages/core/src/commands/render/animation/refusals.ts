/** The stable refusals of render_animation (TECHNICAL_SPEC §7) with the one-line fix each carries. */

import { tableRejection } from '../../noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  MOV_NO_MOTION:
    'add rigid bodies and joints (add_rigid_body, add_body_joint), a joint or parameter to sweep, an auto clip (animate), a keyframe track (add_keyframe), or the still source with a camera path',
  MOV_SOURCE_FAILED: 'run simulate_motion (or motion_study) on its own and fix what it reports',
  MOV_UNKNOWN_ID:
    'name existing ids: rigid body or joint ids (simulation), joint or parameter ids (sweep), clip / entity ids (clips), viewpoint / walkthrough ids (camera: list_viewpoints), camera entity ids (camera.cameraId: add_camera)',
  MOV_FRAME_BUDGET: 'lower fps or the duration, raise playbackRate (simulation), or raise maxFrames (at most 1800)',
  MOV_RENDER_BUDGET:
    'use a smaller width / height or fewer frames; format "mp4" / "gif" has no pixel budget (the host encoder session takes the frames one at a time)',
  MOV_CAMERA_INVALID:
    'give one of view / direction, viewpointId, walkthroughId or cameraId (a camera entity; alone) (orbit may follow view / direction / viewpointId; path only with walkthroughId); direction and orbit.axis finite and non-zero, orbit.turns non-zero',
  MOV_RENDER_INVALID: 'colours are #rgb or #rrggbb',
  MOV_ENCODE_FAILED: 'retry with format "apng" or "frames" (or a smaller size); the summary names the encoder error',
  NATIVE_TOOL_MISSING:
    'this host has no video encoder / native raster: use format "apng" (or "frames") and renderer "reference", or run in the llull CLI / desktop app with llull-compute built',
  TWIN_NO_COLOUR_MAP: 'bind_data_source, set_tag_binding and colour_by_live_value first',
  TWIN_STORE_UNAVAILABLE: 'run through the llull CLI or the desktop app, which keep the series cache',
  TWIN_TIME_INVALID: 'from / to: ISO-8601 with an explicit offset (2026-11-28T10:00:00Z) or epoch milliseconds, from before to',
  TWIN_NO_DATA: 'give from and to, or bind tags that hold data',
  NATIVE_JOB_FAILED: 'retry with renderer "reference"; the job log is in the summary',
};

export const animationRejection = tableRejection(REMEDIATION);
