/**
 * The model as the photo's camera sees it: `render_view` (perspective or orthographic raster, reference renderer) on a copy of the document that
 * holds the chosen entities and the camera as a viewpoint, read back as RGBA from the PNG embedded in the SVG. The input document is never touched.
 */

import { VIEWPORT_FOV_DEGREES } from '../../../model/viewport';
import type { ViewpointCamera } from '../../../model/review';
import type { CadDocument, Entity, Vec3 } from '../../../model/types';
import { base64ToUint8Array } from '../../../lib/base64';
import { decodePng, type DecodedImage } from '../../../lib/pngDecode';
import { createReviewModel } from '../../../model/review';
import type { ExecutionContext } from '../../types';

/** Id of the scratch viewpoint of the estimated camera (it exists only in the copy handed to render_view). */
const SCRATCH_VIEWPOINT = 'photo-camera';
const PNG_IMAGE = /href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/;

export interface ModelRender {
  readonly image: DecodedImage;
  readonly camera: { readonly position: Vec3; readonly target: Vec3; readonly up: Vec3; readonly fovDeg: number | null };
}

/** A perspective viewpoint camera for the fitted pinhole camera (unit direction, unit up orthogonal to it). */
export function perspectiveCamera(position: Vec3, forward: Vec3, up: Vec3, fovDeg: number): ViewpointCamera {
  return {
    projection: 'perspective',
    eye: position,
    direction: forward,
    up,
    fovDeg: fovDeg > 0 && fovDeg < 180 ? fovDeg : VIEWPORT_FOV_DEGREES,
  };
}

/**
 * Renders `source` (entities limited to `entityIds` when given) from `camera` (an existing viewpoint id, or a camera to add as a scratch viewpoint).
 * @failure render_view not registered, refused, or without a picture (no solid in view) -> `{ code, message }`
 */
export function renderModel(
  source: CadDocument,
  ctx: ExecutionContext | undefined,
  view: { readonly viewpointId: string } | { readonly camera: ViewpointCamera },
  entityIds: readonly string[] | undefined,
  width: number,
  height: number,
): ModelRender | { readonly code: string; readonly message: string } {
  const render = ctx?.registry('render_view');
  if (render === undefined) return { code: 'PHOTO_RENDER_UNAVAILABLE', message: 'render_view is not registered in this host' };
  const entities: Record<string, Entity> =
    entityIds === undefined
      ? source.entities
      : Object.fromEntries(entityIds.flatMap((id) => (source.entities[id] === undefined ? [] : [[id, source.entities[id]]])));
  const review = source.review ?? createReviewModel();
  const viewpointId = 'viewpointId' in view ? view.viewpointId : SCRATCH_VIEWPOINT;
  const scratch =
    'camera' in view
      ? {
          ...review,
          viewpoints: {
            ...review.viewpoints,
            [SCRATCH_VIEWPOINT]: { id: SCRATCH_VIEWPOINT, guid: SCRATCH_VIEWPOINT, name: 'photo camera', camera: view.camera },
          },
        }
      : review;
  const copy: CadDocument = { ...source, entities, review: scratch };
  const result = render.run(copy, { viewpointId, width, height, mode: 'raster', renderer: 'reference', hide2D: true }, ctx);
  const data = result.data as { svg?: string; camera?: { position: Vec3; target: Vec3; up: Vec3; fovDeg?: number } } | undefined;
  const match = PNG_IMAGE.exec(data?.svg ?? '');
  if (data === undefined || match === null || data.camera === undefined)
    return {
      code: 'PHOTO_MODEL_EMPTY',
      message: result.rejected === true ? result.summary : 'the model has no solid in view from this camera',
    };
  const bytes = base64ToUint8Array(match[1] as string);
  const decoded = bytes === null ? null : decodePng(bytes);
  if (decoded === null || 'code' in decoded)
    return { code: 'PHOTO_RENDER_UNAVAILABLE', message: 'the render picture could not be read back' };
  if (decoded.image.width !== width || decoded.image.height !== height)
    return {
      code: 'PHOTO_RENDER_UNAVAILABLE',
      message: `render_view returned ${decoded.image.width} x ${decoded.image.height}, not the ${width} x ${height} asked`,
    };
  const { position, target, up, fovDeg } = data.camera;
  return { image: decoded.image, camera: { position, target, up, fovDeg: fovDeg ?? null } };
}
