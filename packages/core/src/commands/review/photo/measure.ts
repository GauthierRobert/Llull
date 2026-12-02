/**
 * Agreement measures of a model raster and a photo raster, and the diff picture: silhouette IoU, chamfer distance from the model's edges to the
 * photo's, recall / precision at a pixel tolerance, the worst connected mismatch region. Pure; all inputs share one `width` x `height` grid.
 *
 * Definitions (named, see docs/decisions/VIZ1-presentation-and-photo-review.md 3):
 *   - recall    = share of model edge pixels with a photo edge within `tolerancePx` (is what the model draws found in the photo?)
 *   - precision = share of photo edge pixels near the model (within `tolerancePx` of its silhouette) with a model edge within `tolerancePx`
 *                 (photo edges in the background do not count against the model)
 *   - mismatch  = silhouette pixels of one side farther than `tolerancePx` from the other side's silhouette
 */

import { sample } from '../../../lib/sample';
import { distanceTransform } from './distance';
import { largestComponent, type PixelBox } from './regions';

export interface Raster {
  /** 1 inside the silhouette. */
  readonly mask: Uint8Array;
  /** 1 on an edge pixel. */
  readonly edges: Uint8Array;
}

export interface Agreement {
  readonly silhouetteIoU: number;
  readonly edgeChamfer: { readonly meanPx: number; readonly p95Px: number };
  readonly edgeRecall: number;
  readonly edgePrecision: number;
  /** Largest connected mismatch region: pixel box and its share of the model silhouette area; null without any mismatch. */
  readonly worstRegion: { readonly box: PixelBox; readonly areaPx: number; readonly shareOfModel: number } | null;
  readonly modelEdgePixels: number;
  readonly photoEdgePixels: number;
}

const count = (values: Uint8Array): number => values.reduce((sum, value) => sum + (value === 0 ? 0 : 1), 0);

/** Nearest-rank percentile `q` (0-1) of an ascending-sorted list. */
const percentile = (sorted: Float32Array, q: number): number => sample(sorted, Math.max(0, Math.ceil(q * sorted.length) - 1));

/** Intersection over union of two masks; 0 when both are empty. */
function iou(a: Uint8Array, b: Uint8Array): number {
  let [both, either] = [0, 0];
  for (let i = 0; i < a.length; i++) {
    const [x, y] = [a[i] !== 0, b[i] !== 0];
    if (x && y) both++;
    if (x || y) either++;
  }
  return either === 0 ? 0 : both / either;
}

export function measureAgreement(model: Raster, photo: Raster, width: number, height: number, tolerancePx: number): Agreement {
  const toPhotoEdges = distanceTransform(photo.edges, width, height);
  const toModelEdges = distanceTransform(model.edges, width, height);
  const toPhotoMask = distanceTransform(photo.mask, width, height);
  const toModelMask = distanceTransform(model.mask, width, height);
  const modelDistances: number[] = [];
  let [found, near, nearMatched] = [0, 0, 0];
  const mismatch = new Uint8Array(width * height);
  for (let i = 0; i < mismatch.length; i++) {
    if (model.edges[i] !== 0) {
      modelDistances.push(sample(toPhotoEdges, i));
      if (sample(toPhotoEdges, i) <= tolerancePx) found++;
    }
    if (photo.edges[i] !== 0 && sample(toModelMask, i) <= tolerancePx) {
      near++;
      if (sample(toModelEdges, i) <= tolerancePx) nearMatched++;
    }
    const modelOnly = model.mask[i] !== 0 && photo.mask[i] === 0 && sample(toPhotoMask, i) > tolerancePx;
    const photoOnly = photo.mask[i] !== 0 && model.mask[i] === 0 && sample(toModelMask, i) > tolerancePx;
    mismatch[i] = modelOnly || photoOnly ? 1 : 0;
  }
  const sorted = Float32Array.from(modelDistances).sort();
  const worst = largestComponent(mismatch, width, height);
  const modelArea = count(model.mask);
  return {
    silhouetteIoU: iou(model.mask, photo.mask),
    edgeChamfer: {
      meanPx: sorted.length === 0 ? 0 : sorted.reduce((sum, d) => sum + d, 0) / sorted.length,
      p95Px: percentile(sorted, 0.95),
    },
    edgeRecall: sorted.length === 0 ? 0 : found / sorted.length,
    edgePrecision: near === 0 ? 0 : nearMatched / near,
    worstRegion: worst === null ? null : { box: worst.box, areaPx: worst.area, shareOfModel: modelArea === 0 ? 0 : worst.area / modelArea },
    modelEdgePixels: sorted.length,
    photoEdgePixels: count(photo.edges),
  };
}

const MODEL_EDGE: readonly number[] = [220, 30, 30];
const PHOTO_ONLY_EDGE: readonly number[] = [30, 90, 230];
const REGION_OUTLINE: readonly number[] = [255, 160, 0];

/**
 * RGBA diff picture: the photo faded to a light grey, photo-only edges (no model edge within the tolerance) in blue, model edges in red, the worst
 * mismatch region boxed in orange. @pure
 */
export function diffImage(
  grey: Float32Array,
  model: Raster,
  photo: Raster,
  width: number,
  height: number,
  tolerancePx: number,
  worst: PixelBox | null,
): Uint8Array {
  const toModelEdges = distanceTransform(model.edges, width, height);
  const rgba = new Uint8Array(width * height * 4);
  const paint = (i: number, color: readonly number[]): void => {
    [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]] = [sample(color, 0), sample(color, 1), sample(color, 2), 255];
  };
  for (let i = 0; i < width * height; i++) {
    const fade = Math.round(255 * 0.45 + sample(grey, i) * 0.55);
    paint(i, [fade, fade, fade]);
    if (photo.edges[i] !== 0 && sample(toModelEdges, i) > tolerancePx) paint(i, PHOTO_ONLY_EDGE);
    if (model.edges[i] !== 0) paint(i, MODEL_EDGE);
  }
  if (worst !== null)
    for (let y = worst.y0; y <= worst.y1; y++)
      for (let x = worst.x0; x <= worst.x1; x++)
        if (y === worst.y0 || y === worst.y1 || x === worst.x0 || x === worst.x1) paint(y * width + x, REGION_OUTLINE);
  return rgba;
}
