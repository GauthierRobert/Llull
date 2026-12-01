/** compare_to_photo (VIZ1-b): review a model render against a reference photograph in the image asset store. */

import { sample } from '../../lib/sample';
import { decodePng, type DecodedImage } from '../../lib/pngDecode';
import { encodePng } from '../../lib/png';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { codedRejection, report } from '../noop';
import { fitCamera, MIN_PAIRS, type PointPair } from './photo/cameraFit';
import { detectEdges } from './photo/edges';
import { photoForeground } from './photo/foreground';
import { flattenOverWhite, greyOf, resizeToWidth } from './photo/imageOps';
import { diffImage, measureAgreement, type Raster } from './photo/measure';
import { perspectiveCamera, renderModel } from './photo/modelRender';

const COMMAND = 'compare_to_photo';
/** Calibration targets (VIZ1 3.1): not gates until the real-photo corpus has measured them. */
export const PHOTO_MATCH_IOU = 0.9;
export const PHOTO_MATCH_EDGE_RECALL = 0.8;
/** The largest connected mismatch region may cover at most this share of the model silhouette for a match. */
export const PHOTO_MATCH_REGION_SHARE = 0.02;
/** Reprojection error (RMS pixels) above which an estimated camera is poor and the verdict is inconclusive. */
export const PHOTO_CAMERA_POOR_PX = 5;
const DEFAULT_WIDTH = 1600;
/** render_view clamps its size to [64, 2000]: the analysis image stays inside it. */
const MAX_ANALYSIS_SIDE = 2000;
const MIN_ANALYSIS_SIDE = 64;
const KEY = /^[0-9a-f]{64}$/;
const OPAQUE = 128;

const REMEDY: Readonly<Record<string, string>> = {
  PHOTO_ASSET_UNAVAILABLE:
    'Store the photo first: the CLI `file=PATH` puts it (JPEG converted to PNG) in the image asset store and fills imageKey.',
  PHOTO_IMAGE_UNSUPPORTED: 'Give a non-interlaced PNG (the CLI converts a JPEG photo itself), at most 40 megapixels.',
  PHOTO_CAMERA_INVALID: 'Pick at least 6 pairs of a model point and its pixel in the photo, not all on one line or plane, then retry.',
  PHOTO_VIEWPOINT_NOT_FOUND: 'List the viewpoints with list_viewpoints, or give camera.kind "points".',
  PHOTO_ENTITY_NOT_FOUND: 'Give ids of entities of this document.',
  PHOTO_MODEL_EMPTY: 'The model has no solid in view from this camera: check entityIds and the camera.',
  PHOTO_MASK_SIZE: 'The mask image must have exactly the size of the photo.',
  PHOTO_RENDER_UNAVAILABLE: 'The host cannot render the model here.',
};

const refuse = (doc: CadDocument, code: string, message: string, paths: readonly string[] = []): CommandResult =>
  codedRejection(doc, COMMAND, code, message, REMEDY[code] ?? 'see the command description', [], paths);

const maskOf = (image: DecodedImage): Uint8Array => {
  const mask = new Uint8Array(image.width * image.height);
  for (let i = 0; i < mask.length; i++) {
    const luma = 0.299 * sample(image.rgba, i * 4) + 0.587 * sample(image.rgba, i * 4 + 1) + 0.114 * sample(image.rgba, i * 4 + 2);
    mask[i] = sample(image.rgba, i * 4 + 3) >= OPAQUE && luma >= OPAQUE ? 1 : 0;
  }
  return mask;
};

const pairParam = z.object({
  model: vec3('Model point [x, y, z] in document units.'),
  image: z
    .tuple([z.number(), z.number()])
    .describe('Where that point is in the PHOTO: [x, y] pixels of the stored photo, x right, y down, (0, 0) its top-left corner.'),
});

/** Status, codes and the one-paragraph summary of a measured agreement (the reprojection error is in photo pixels, null for a viewpoint). */
function verdict(
  agreement: ReturnType<typeof measureAgreement>,
  reprojectionErrorPx: number | null,
  width: number,
  height: number,
  imageKey: string,
): { status: 'match' | 'deviation' | 'inconclusive'; codes: string[]; summary: string } {
  const poor = reprojectionErrorPx !== null && reprojectionErrorPx > PHOTO_CAMERA_POOR_PX;
  const agrees =
    agreement.silhouetteIoU >= PHOTO_MATCH_IOU &&
    agreement.edgeRecall >= PHOTO_MATCH_EDGE_RECALL &&
    (agreement.worstRegion?.shareOfModel ?? 0) < PHOTO_MATCH_REGION_SHARE;
  const status = poor ? 'inconclusive' : agrees ? 'match' : 'deviation';
  const codes = [...(poor ? ['PHOTO_CAMERA_POOR'] : []), ...(!poor && !agrees ? ['PHOTO_DEVIATION'] : [])];
  const region = agreement.worstRegion;
  const summary =
    `compare_to_photo: ${status}${codes.length > 0 ? ` (${codes.join(', ')})` : ''}; silhouette IoU ${agreement.silhouetteIoU.toFixed(3)}, edge recall ${agreement.edgeRecall.toFixed(3)}, ` +
    `precision ${agreement.edgePrecision.toFixed(3)}, chamfer mean ${agreement.edgeChamfer.meanPx.toFixed(2)} px / p95 ${agreement.edgeChamfer.p95Px.toFixed(2)} px at ${width} x ${height}` +
    (reprojectionErrorPx === null
      ? ''
      : `; camera reprojection error ${reprojectionErrorPx.toFixed(2)} photo px${poor ? ' (poor: re-pick the points)' : ''}`) +
    (region === null || status === 'match'
      ? ''
      : `; worst region x ${region.box.x0}-${region.box.x1}, y ${region.box.y0}-${region.box.y1} (${region.areaPx} analysis px)`) +
    `; diff image ${imageKey}. Pixel agreement does not prove dimensions: measure them.`;
  return { status, codes, summary };
}

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]; the diff picture is an idempotent write to the image asset store
 * @invariant camera 'points': DLT + Levenberg-Marquardt on rotation, translation, focal length; principal point at the image centre, no lens distortion (named assumptions)
 * @invariant deterministic: fixed thresholds and loops, no randomness; the same photo, document and params give the same data and the same diff key
 * @failure no asset store / unknown or unreadable image -> PHOTO_ASSET_UNAVAILABLE; not a PNG, interlaced or too large -> PHOTO_IMAGE_UNSUPPORTED; < 6 pairs or degenerate points -> PHOTO_CAMERA_INVALID;
 *   unknown viewpoint / entity -> PHOTO_VIEWPOINT_NOT_FOUND / PHOTO_ENTITY_NOT_FOUND; nothing of the model in view -> PHOTO_MODEL_EMPTY; wrong mask size -> PHOTO_MASK_SIZE
 */
export const compareToPhoto = defineCommand({
  name: COMMAND,
  annotations: { readOnly: true, idempotent: true },
  description:
    "Review the model against a reference PHOTOGRAPH of the real part: renders the model from the photo's camera and measures how well the two agree. " +
    'The photo must be in the image asset store (CLI: `file=PHOTO.jpg` or .png stores it, converts a JPEG to PNG and fills imageKey). ' +
    'Camera: { kind: "viewpoint", viewpointId } uses a saved viewpoint (the photo must have been taken from there), or { kind: "points", pairs } estimates the camera from at least 6 ' +
    'pairs { model: [x,y,z], image: [x,y] } (pixels of the photo), not all on one line or plane; it assumes a pinhole camera with the principal point at the image centre and NO lens distortion. ' +
    'Returns data { camera { position, target, up, fovDeg, reprojectionErrorPx (RMS distance in PHOTO pixels, null for a viewpoint) }, analysis { width, height, scale }, silhouetteIoU, ' +
    'edgeChamfer { meanPx, p95Px } (distance from each model edge pixel to the nearest photo edge), edgeRecall (model edges found in the photo within edgeTolerancePx), edgePrecision ' +
    '(photo edges near the model that the model also draws), worstRegion { box { x0, y0, x1, y1 }, areaPx, shareOfModel } (largest connected silhouette mismatch, in analysis pixels: the photo scaled down to at most `width` x 2000), diff { imageKey } ' +
    '(a picture in the image asset store: model edges red, photo-only edges blue, worst region boxed orange; the CLI --save writes it), status, codes[] }. ' +
    'status "match": silhouetteIoU >= 0.9, edgeRecall >= 0.8 and the worst region under 2 % of the model silhouette (calibration targets, not yet measured on real photographs); ' +
    '"deviation" (code PHOTO_DEVIATION, see worstRegion) otherwise; "inconclusive" when an estimated camera has reprojectionErrorPx > 5 photo pixels (code PHOTO_CAMERA_POOR: re-pick the points). ' +
    "The photo foreground is the pixels far from the border colour (give maskKey, a PNG mask of the photo's size with the object white, for a cluttered background); lighting and colour are not compared. " +
    'Pixel agreement does NOT prove dimensions: read sizes from the model with measure_distance, measure_bounding_box and measure_deviation, and compare them with dimensions measured on the part. Does not modify the document. ' +
    'Refusals carry error.code PHOTO_ASSET_UNAVAILABLE, PHOTO_IMAGE_UNSUPPORTED, PHOTO_CAMERA_INVALID, PHOTO_VIEWPOINT_NOT_FOUND, PHOTO_ENTITY_NOT_FOUND, PHOTO_MODEL_EMPTY, PHOTO_MASK_SIZE, PHOTO_RENDER_UNAVAILABLE.',
  params: z.object({
    imageKey: z
      .string()
      .regex(KEY)
      .describe('sha256 (64 lowercase hex) of the photo in the image asset store (the CLI `file=PATH` fills it).'),
    camera: z
      .discriminatedUnion('kind', [
        z.object({
          kind: z.literal('viewpoint').describe('Use a saved viewpoint as the photo camera.'),
          viewpointId: z.string().describe('Id of a saved viewpoint (save_viewpoint) the photo was taken from.'),
        }),
        z.object({
          kind: z.literal('points').describe('Estimate the photo camera from point correspondences.'),
          pairs: z
            .array(pairParam)
            .max(200)
            .describe(`At least ${MIN_PAIRS} correspondences, spread over the part and not all on one plane or line.`),
        }),
      ])
      .describe('Where the photo was taken from: a saved viewpoint, or point correspondences to estimate the camera.'),
    entityIds: z.array(z.string()).optional().describe('Compare only these entities (default: every visible solid).'),
    edgeTolerancePx: z.number().min(0.5).max(50).optional().describe('Edge agreement tolerance in analysis pixels, default 3.'),
    width: z
      .number()
      .int()
      .min(64)
      .max(2000)
      .optional()
      .describe(
        `Analysis width in pixels (the photo is scaled down to it, never up; the height is also capped at ${MAX_ANALYSIS_SIDE}), default ${DEFAULT_WIDTH}.`,
      ),
    maskKey: z
      .string()
      .regex(KEY)
      .optional()
      .describe(
        "Image-store key of a PNG mask of the photo's exact size: white = the object. Replaces the automatic background removal. The CLI takes `maskFile=PATH` and fills this.",
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const assets = ctx?.imageAssets ?? null;
    if (assets === null) return refuse(doc, 'PHOTO_ASSET_UNAVAILABLE', 'no image asset store is installed here', ['imageKey']);
    const read = (key: string, path: string): DecodedImage | CommandResult => {
      const bytes = assets.readImage(key);
      if (bytes === null)
        return refuse(doc, 'PHOTO_ASSET_UNAVAILABLE', `image ${key} is not in the image asset store of this process`, [path]);
      const decoded = decodePng(bytes);
      return 'code' in decoded ? refuse(doc, 'PHOTO_IMAGE_UNSUPPORTED', `${decoded.code}: ${decoded.message}`, [path]) : decoded.image;
    };
    const source = read(params.imageKey, 'imageKey');
    if ('summary' in source) return source;
    const unknown = (params.entityIds ?? []).filter((id) => doc.entities[id] === undefined);
    if (unknown.length > 0) return refuse(doc, 'PHOTO_ENTITY_NOT_FOUND', `no entity ${unknown.join(', ')}`, ['entityIds']);
    const photo = resizeToWidth(
      source,
      Math.floor(source.width * Math.min(1, (params.width ?? DEFAULT_WIDTH) / source.width, MAX_ANALYSIS_SIDE / source.height)),
    );
    if (Math.min(photo.width, photo.height) < MIN_ANALYSIS_SIDE)
      return refuse(
        doc,
        'PHOTO_IMAGE_UNSUPPORTED',
        `the analysis image would be ${photo.width} x ${photo.height}: both sides must be at least ${MIN_ANALYSIS_SIDE} px (photo ${source.width} x ${source.height}, width ${params.width ?? DEFAULT_WIDTH})`,
        ['width'],
      );
    const scale = photo.width / source.width;
    let view: Parameters<typeof renderModel>[2];
    let reprojectionErrorPx: number | null = null;
    if (params.camera.kind === 'viewpoint') {
      if (doc.review?.viewpoints[params.camera.viewpointId] === undefined)
        return refuse(doc, 'PHOTO_VIEWPOINT_NOT_FOUND', `no viewpoint '${params.camera.viewpointId}'`, ['camera']);
      view = { viewpointId: params.camera.viewpointId };
    } else {
      const pairs: PointPair[] = params.camera.pairs.map((pair) => ({
        model: pair.model,
        image: [pair.image[0] * scale, (pair.image[1] * photo.height) / source.height],
      }));
      const fit = fitCamera(pairs, photo.width, photo.height);
      if ('code' in fit) return refuse(doc, fit.code, fit.message, ['camera']);
      reprojectionErrorPx = fit.reprojectionErrorPx / scale;
      view = { camera: perspectiveCamera(fit.position, fit.forward, fit.up, fit.fovDeg) };
    }
    const model = renderModel(doc, ctx, view, params.entityIds, photo.width, photo.height);
    if ('code' in model) return refuse(doc, model.code, model.message);
    let photoMask: Uint8Array;
    if (params.maskKey === undefined) photoMask = photoForeground(flattenOverWhite(photo), photo.width, photo.height);
    else {
      const given = read(params.maskKey, 'maskKey');
      if ('summary' in given) return given;
      if (given.width !== source.width || given.height !== source.height)
        return refuse(doc, 'PHOTO_MASK_SIZE', 'the mask is not the size of the photo', ['maskKey']);
      photoMask = maskOf(resizeToWidth(given, photo.width));
    }
    const { width, height } = photo;
    const modelMask = new Uint8Array(width * height);
    for (let i = 0; i < modelMask.length; i++) modelMask[i] = sample(model.image.rgba, i * 4 + 3) >= OPAQUE ? 1 : 0;
    if (modelMask.every((value) => value === 0)) return refuse(doc, 'PHOTO_MODEL_EMPTY', 'the model has no solid in view from this camera');
    const photoGrey = greyOf(flattenOverWhite(photo));
    const modelRaster: Raster = { mask: modelMask, edges: detectEdges(greyOf(flattenOverWhite(model.image)), width, height) };
    const photoRaster: Raster = { mask: photoMask, edges: detectEdges(photoGrey, width, height) };
    const tolerance = params.edgeTolerancePx ?? 3;
    const agreement = measureAgreement(modelRaster, photoRaster, width, height, tolerance);
    let imageKey: string;
    try {
      const picture = diffImage(photoGrey, modelRaster, photoRaster, width, height, tolerance, agreement.worstRegion?.box ?? null);
      imageKey = assets.writeImage(encodePng(width, height, picture, true));
    } catch {
      return refuse(doc, 'PHOTO_ASSET_UNAVAILABLE', 'the image asset store could not write the diff picture');
    }
    const { status, codes, summary } = verdict(agreement, reprojectionErrorPx, width, height, imageKey);
    const region = agreement.worstRegion;
    return report(doc, summary, {
      camera: { source: params.camera.kind, ...model.camera, reprojectionErrorPx },
      analysis: { width, height, scale },
      silhouetteIoU: agreement.silhouetteIoU,
      edgeChamfer: agreement.edgeChamfer,
      edgeRecall: agreement.edgeRecall,
      edgePrecision: agreement.edgePrecision,
      worstRegion: region,
      diff: { imageKey },
      status,
      codes,
    });
  },
});
