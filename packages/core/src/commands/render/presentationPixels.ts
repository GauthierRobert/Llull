/**
 * Presentation per-pixel stage (VIZ1-a): the resolve of `rasterScenePixels` when the scene carries a `RasterLook`. On the supersampled
 * buffers it computes deterministic screen-space ambient occlusion (8 fixed directions x 4 fixed radii, horizon based, then a 5 x 5
 * depth-aware blur), thick dark outlines (creases 2 px, silhouettes 3 px) and soft contact shadows, then averages down. No random numbers,
 * fixed loop order, f64 arithmetic in the order written: the native twin (`solver/crates/llull-raster/src/scene_presentation.rs`)
 * reproduces the bytes.
 * @pure
 */

import { elementAt } from '../../lib/elementAt';
import type { RasterLook, RasterScene } from '../../model/raster';
import { EDGE_FEATURE, EDGE_SILHOUETTE, type Buffers, edgeKinds, value } from './rasterBuffers';

const DIAGONAL = 0.7071067811865476;
const AO_DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [DIAGONAL, DIAGONAL],
  [0, 1],
  [-DIAGONAL, DIAGONAL],
  [-1, 0],
  [-DIAGONAL, -DIAGONAL],
  [0, -1],
  [DIAGONAL, -DIAGONAL],
];
/** The 4 sampling radii as fractions of `look.aoRadius`. */
const AO_RADIUS_STEPS: readonly number[] = [0.15, 0.35, 0.65, 1];
/** Mean over the 8 directions times 2: one wall can only occlude half of the directions, so a pixel at its foot reads about the full occlusion of that wall. */
const AO_GAIN = 0.25;
/** Slope (depth per unit of run, relative) below which a neighbour counts as lying in the surface plane: absorbs depth rounding and perspective curvature. */
const AO_BIAS = 0.05;
/** The depth-aware blur averages the (2 x AO_BLUR_RADIUS + 1)^2 neighbourhood. */
const AO_BLUR_RADIUS = 2;
/** Strength of a hatched cap stripe (as in the engineering resolve). */
const HATCH_SHADE = 0.6;

/** Per-pixel linear depth (perspective: -1 / z) and whether the pixel shows a solid face (not empty, not a sketch stroke). */
function depthField(scene: RasterScene, buffers: Buffers): { linear: Float64Array; solid: Uint8Array } {
  const { width, height, depth, face } = buffers;
  const linear = new Float64Array(width * height);
  const solid = new Uint8Array(width * height);
  const perspective = scene.projection === 'perspective';
  for (let i = 0; i < width * height; i += 1) {
    const f = elementAt(face, i);
    if (f < 0 || (value(scene.faces, f * 8 + 7) & 2) !== 0) continue;
    solid[i] = 1;
    linear[i] = perspective ? -1 / elementAt(depth, i) : elementAt(depth, i);
  }
  return { linear, solid };
}

/** Sample offsets `[ox, oy, run in pixels]` per direction and radius step (direction-major). */
function sampleOffsets(look: RasterLook): number[][] {
  const offsets: number[][] = [];
  for (const [dx, dy] of AO_DIRECTIONS)
    for (const step of AO_RADIUS_STEPS) {
      const radius = look.aoRadius * step;
      const [ox, oy] = [Math.floor(dx * radius + 0.5), Math.floor(dy * radius + 0.5)];
      offsets.push([ox, oy, Math.sqrt(ox * ox + oy * oy)]);
    }
  return offsets;
}

/** Largest component difference of the unit normals of two faces below which they lie in the same plane direction (1-px face strips of one surface). */
const SAME_NORMAL = 1e-9;

/** True when faces `a` and `b` are one surface: the same face, or the same owner with the same normal (a surface split into thin strips). */
function sameSurface(faces: Float64Array, a: number, b: number): boolean {
  if (a === b) return true;
  if (a < 0 || b < 0 || value(faces, a * 8 + 6) !== value(faces, b * 8 + 6)) return false;
  for (let k = 3; k < 6; k += 1) if (Math.abs(value(faces, a * 8 + k) - value(faces, b * 8 + k)) > SAME_NORMAL) return false;
  return true;
}

/** Depth slope per pixel (x, y) of the pixel's own surface: central difference, one-sided at a surface boundary, 0 when no neighbour shares the surface. */
function faceSlope(
  faces: Float64Array,
  linear: Float64Array,
  face: Int32Array,
  i: number,
  x: number,
  y: number,
  w: number,
  h: number,
): [number, number] {
  const d0 = elementAt(linear, i);
  const own = elementAt(face, i);
  const same = (offset: number): boolean => sameSurface(faces, own, elementAt(face, i + offset));
  const along = (before: boolean, after: boolean, step: number): number =>
    before && after
      ? (elementAt(linear, i + step) - elementAt(linear, i - step)) * 0.5
      : after
        ? elementAt(linear, i + step) - d0
        : before
          ? d0 - elementAt(linear, i - step)
          : 0;
  return [along(x > 0 && same(-1), x + 1 < w && same(1), 1), along(y > 0 && same(-w), y + 1 < h && same(w), w)];
}

/** Largest horizon occlusion of the 4 radii along direction `direction` from pixel (x, y), see `rawOcclusion`. */
function directionOcclusion(
  buffers: Buffers,
  linear: Float64Array,
  solid: Uint8Array,
  offsets: readonly number[][],
  at: { x: number; y: number; direction: number; d0: number; slope: readonly [number, number]; size: number; radius: number },
): number {
  const { width: w, height: h } = buffers;
  let best = 0;
  for (let step = 0; step < AO_RADIUS_STEPS.length; step += 1) {
    const offset = elementAt(offsets, at.direction * AO_RADIUS_STEPS.length + step);
    const [ox, oy, pixels] = [elementAt(offset, 0), elementAt(offset, 1), elementAt(offset, 2)];
    const [qx, qy] = [at.x + ox, at.y + oy];
    if ((ox === 0 && oy === 0) || qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
    const q = qy * w + qx;
    if (solid[q] === 0) continue;
    const run = pixels * at.size;
    const lifted = at.d0 + at.slope[0] * ox + at.slope[1] * oy - elementAt(linear, q) - AO_BIAS * run;
    if (!(lifted > 0)) continue;
    const range = Math.sqrt(lifted * lifted + run * run);
    const ratio = range / at.radius;
    const falloff = 1 - ratio * ratio;
    if (!(falloff > 0)) continue;
    const occlusion = (lifted / range) * falloff;
    if (occlusion > best) best = occlusion;
  }
  return best;
}

/**
 * Raw occlusion in [0, 1] of the solid pixels: (sum over the 8 directions of the largest horizon occlusion over the 4 radii, each
 * `lifted / range * (1 - (range / R)^2)`, times `AO_GAIN`, capped at 1) with `lifted` the depth the neighbour stands above the tangent plane of its own face (central depth
 * slope of the same face), `range` its distance and `R` the world AO radius. Neighbours that are empty or strokes never occlude.
 */
function rawOcclusion(scene: RasterScene, look: RasterLook, buffers: Buffers, linear: Float64Array, solid: Uint8Array): Float32Array {
  const { width: w, height: h, face } = buffers;
  const raw = new Float32Array(w * h);
  const offsets = sampleOffsets(look);
  const perspective = scene.projection === 'perspective';
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (solid[i] === 0) continue;
      const d0 = elementAt(linear, i);
      const size = perspective ? d0 / look.focal : look.pixelWorld;
      const slope = faceSlope(scene.faces, linear, face, i, x, y, w, h);
      let total = 0;
      for (let direction = 0; direction < AO_DIRECTIONS.length; direction += 1)
        total += directionOcclusion(buffers, linear, solid, offsets, { x, y, direction, d0, slope, size, radius: look.aoRadius * size });
      raw[i] = Math.min(1, total * AO_GAIN);
    }
  return raw;
}

/** 5 x 5 box blur of `raw` over the solid pixels within `depthJump` (linear depth) of the centre. */
function blurOcclusion(raw: Float32Array, buffers: Buffers, linear: Float64Array, solid: Uint8Array, depthJump: number): Float32Array {
  const { width: w, height: h } = buffers;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (solid[i] === 0) continue;
      const d0 = elementAt(linear, i);
      let [sum, weights] = [0, 0];
      for (let dy = -AO_BLUR_RADIUS; dy <= AO_BLUR_RADIUS; dy += 1) {
        const qy = y + dy;
        if (qy < 0 || qy >= h) continue;
        for (let dx = -AO_BLUR_RADIUS; dx <= AO_BLUR_RADIUS; dx += 1) {
          const qx = x + dx;
          if (qx < 0 || qx >= w) continue;
          const q = qy * w + qx;
          if (solid[q] === 0 || Math.abs(elementAt(linear, q) - d0) > depthJump) continue;
          sum += elementAt(raw, q);
          weights += 1;
        }
      }
      out[i] = sum / weights;
    }
  return out;
}

/**
 * Ambient occlusion of the solid pixels of `buffers`, 0 = open, 1 = fully occluded (before the look's strength); 0 for empty / stroke pixels.
 * @invariant a pixel whose neighbourhood lies in one plane gets 0; neighbours across a depth jump above `scene.depthJump` do not bleed in
 */
export function occlusionField(scene: RasterScene, look: RasterLook, buffers: Buffers): Float32Array {
  const { linear, solid } = depthField(scene, buffers);
  return blurOcclusion(rawOcclusion(scene, look, buffers, linear, solid), buffers, linear, solid, scene.depthJump);
}

/**
 * 1 where a `kinds` pixel with `bit` lies in the `width`-wide window (in x and y) ending at the pixel. Edge pixels are sparse, so each one
 * marks the pixels whose window it falls into (the same set as a separable max filter).
 */
function dilate(kinds: Uint8Array, bit: number, w: number, h: number, width: number): Uint8Array {
  const low = width >> 1;
  const high = width - 1 - low;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      if ((elementAt(kinds, y * w + x) & bit) === 0) continue;
      for (let py = Math.max(0, y - high); py <= Math.min(h - 1, y + low); py += 1)
        for (let px = Math.max(0, x - high); px <= Math.min(w - 1, x + low); px += 1) out[py * w + px] = 1;
    }
  return out;
}

/** Blurred contact-shadow coverage as integer window sums over the box that can hold any (`x0`, `y0`, `bw` x `bh`); 0 outside it. */
interface Shadow {
  readonly x0: number;
  readonly y0: number;
  readonly bw: number;
  readonly bh: number;
  readonly sums: Int32Array;
}

const shadowAt = (shadow: Shadow, x: number, y: number): number =>
  x < shadow.x0 || y < shadow.y0 || x >= shadow.x0 + shadow.bw || y >= shadow.y0 + shadow.bh
    ? 0
    : elementAt(shadow.sums, (y - shadow.y0) * shadow.bw + (x - shadow.x0));

/** The shadow loops (`loops` records [first, first + count)) rasterised (even-odd scanline coverage) and box-blurred (two prefix-sum passes, exact in integers). */
function shadowCoverage(scene: RasterScene, look: RasterLook, w: number, h: number): Shadow | null {
  const ring = (l: number): [number, number] => [value(scene.loops, l * 2), value(scene.loops, l * 2 + 1)];
  const last = look.shadowFirstLoop + look.shadowLoopCount;
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let l = look.shadowFirstLoop; l < last; l += 1) {
    const [first, count] = ring(l);
    for (let k = 0; k < count; k += 1) {
      const [px, py] = [value(scene.points, (first + k) * 3), value(scene.points, (first + k) * 3 + 1)];
      [minX, maxX, minY, maxY] = [Math.min(minX, px), Math.max(maxX, px), Math.min(minY, py), Math.max(maxY, py)];
    }
  }
  if (!(minX <= maxX && minY <= maxY) || maxX < 0 || maxY < 0 || minX > w || minY > h) return null;
  const r = look.shadowBlur;
  const x0 = Math.max(0, Math.max(0, Math.floor(minX)) - (r + 1));
  const y0 = Math.max(0, Math.max(0, Math.floor(minY)) - (r + 1));
  const x1 = Math.min(w - 1, Math.max(0, Math.ceil(maxX)) + r + 1);
  const y1 = Math.min(h - 1, Math.max(0, Math.ceil(maxY)) + r + 1);
  const [bw, bh] = [x1 - x0 + 1, y1 - y0 + 1];
  const mask = new Uint8Array(bw * bh);
  const crossings: number[] = [];
  for (let l = look.shadowFirstLoop; l < last; l += 1) {
    const [first, count] = ring(l);
    if (count === 0) continue;
    const px = (k: number): number => value(scene.points, (first + (k % count)) * 3);
    const py = (k: number): number => value(scene.points, (first + (k % count)) * 3 + 1);
    let [top, bottom] = [Infinity, -Infinity];
    for (let k = 0; k < count; k += 1) [top, bottom] = [Math.min(top, py(k)), Math.max(bottom, py(k))];
    const yEnd = Math.min(h - 1, Math.floor(bottom - 0.5));
    for (let y = Math.max(0, Math.ceil(top - 0.5)); y <= yEnd; y += 1) {
      const sy = y + 0.5;
      crossings.length = 0;
      for (let k = 0; k < count; k += 1) {
        const [ax, ay, bx, by] = [px(k), py(k), px(k + 1), py(k + 1)];
        if (ay === by) continue;
        if ((sy >= ay && sy < by) || (sy >= by && sy < ay)) crossings.push(ax + ((sy - ay) / (by - ay)) * (bx - ax));
      }
      crossings.sort((m, n) => m - n);
      for (let k = 0; k + 1 < crossings.length; k += 2) {
        const xb = Math.min(w - 1, Math.floor(elementAt(crossings, k + 1) - 0.5));
        for (let x = Math.max(0, Math.ceil(elementAt(crossings, k) - 0.5)); x <= xb; x += 1) mask[(y - y0) * bw + (x - x0)] = 1;
      }
    }
  }
  const across = new Int32Array(bw * bh);
  const rowPrefix = new Int32Array(bw + 1);
  for (let y = 0; y < bh; y += 1) {
    for (let x = 0; x < bw; x += 1) rowPrefix[x + 1] = elementAt(rowPrefix, x) + elementAt(mask, y * bw + x);
    for (let x = 0; x < bw; x += 1)
      across[y * bw + x] = elementAt(rowPrefix, Math.min(bw, x + r + 1)) - elementAt(rowPrefix, Math.max(0, x - r));
  }
  const column = new Int32Array((bh + 1) * bw);
  for (let y = 0; y < bh; y += 1)
    for (let x = 0; x < bw; x += 1) column[(y + 1) * bw + x] = elementAt(column, y * bw + x) + elementAt(across, y * bw + x);
  const sums = new Int32Array(bw * bh);
  for (let y = 0; y < bh; y += 1) {
    const [top, bottom] = [Math.max(0, y - r), Math.min(bh, y + r + 1)];
    for (let x = 0; x < bw; x += 1) sums[y * bw + x] = elementAt(column, bottom * bw + x) - elementAt(column, top * bw + x);
  }
  return { x0, y0, bw, bh, sums };
}

/** RGBA of the logical image of a scene with a presentation look (see the module doc). */
export function presentationPixels(scene: RasterScene, look: RasterLook, buffers: Buffers): Uint8Array {
  const { width, height, samples, faces } = scene;
  const { width: w, height: h, face } = buffers;
  const kinds = edgeKinds(scene, buffers);
  const feature = dilate(kinds, EDGE_FEATURE, w, h, look.edgeWidth);
  const silhouette = dilate(kinds, EDGE_SILHOUETTE, w, h, look.silhouetteWidth);
  const occlusion = occlusionField(scene, look, buffers);
  const shadowed = look.shadowOpacity > 0 && look.shadowLoopCount > 0;
  const shadow = shadowed ? shadowCoverage(scene, look, w, h) : null;
  const shadowArea = (2 * look.shadowBlur + 1) * (2 * look.shadowBlur + 1);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      let [r, g, b, a] = [0, 0, 0, 0];
      for (let dy = 0; dy < samples; dy += 1)
        for (let dx = 0; dx < samples; dx += 1) {
          const [sx, sy] = [x * samples + dx, y * samples + dy];
          const index = sy * w + sx;
          const f = elementAt(face, index);
          const line = f >= 0 && (value(faces, f * 8 + 7) & 2) !== 0;
          if (f >= 0 && line) {
            r += value(faces, f * 8);
            g += value(faces, f * 8 + 1);
            b += value(faces, f * 8 + 2);
            a += 1;
          } else if (feature[index] === 1 || silhouette[index] === 1) {
            r += look.outlineRgb[0];
            g += look.outlineRgb[1];
            b += look.outlineRgb[2];
            a += 1;
          } else if (f >= 0) {
            const hatch = (value(faces, f * 8 + 7) & 1) !== 0 && (sx + sy) % (6 * samples) < samples ? HATCH_SHADE : 1;
            const shadeBy = (1 - look.aoStrength * elementAt(occlusion, index)) * hatch;
            r += value(faces, f * 8) * shadeBy;
            g += value(faces, f * 8 + 1) * shadeBy;
            b += value(faces, f * 8 + 2) * shadeBy;
            a += 1;
          } else if (shadow !== null) {
            const alpha = look.shadowOpacity * (shadowAt(shadow, sx, sy) / shadowArea);
            if (alpha <= 0) continue;
            r += look.shadowRgb[0] * alpha;
            g += look.shadowRgb[1] * alpha;
            b += look.shadowRgb[2] * alpha;
            a += alpha;
          }
        }
      if (a === 0) continue;
      const out = (y * width + x) * 4;
      rgba[out] = Math.round(r / a);
      rgba[out + 1] = Math.round(g / a);
      rgba[out + 2] = Math.round(b / a);
      rgba[out + 3] = Math.round((255 * a) / (samples * samples));
    }
  return rgba;
}
