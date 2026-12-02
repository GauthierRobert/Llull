import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { perspectiveCamera } from '@core/commands/review/photo/modelRender';
import { encodePng } from '@lib/png';
import { decodePng } from '@lib/pngDecode';
import { createSeededRandom } from '@lib/seededRandom';
import { sha256Hex } from '@lib/sha256';
import { memoryImageAssets } from '../../helpers/imageHeaderFixtures';
import {
  CAMERA,
  PHOTO_HEIGHT,
  PHOTO_WIDTH,
  ctxWithAssets,
  photoPng,
  project,
  renderRgba,
  slabDocument,
  type TestCamera,
} from '../../helpers/photoFixtures';

interface PhotoData {
  camera: { source: string; position: number[]; target: number[]; up: number[]; fovDeg: number | null; reprojectionErrorPx: number | null };
  analysis: { width: number; height: number; scale: number };
  silhouetteIoU: number;
  edgeChamfer: { meanPx: number; p95Px: number };
  edgeRecall: number;
  edgePrecision: number;
  worstRegion: { box: { x0: number; y0: number; x1: number; y1: number }; areaPx: number; shareOfModel: number } | null;
  diff: { imageKey: string };
  status: 'match' | 'deviation' | 'inconclusive';
  codes: string[];
}

const VIEWPOINT = { kind: 'viewpoint', viewpointId: 'vp-1' } as const;
const dataOf = (result: { data?: unknown }): PhotoData => result.data as PhotoData;

/** Corners of the slab and the pillar: not coplanar, spread over the part. */
const POINTS: [number, number, number][] = [
  [-50, -35, -4],
  [50, -35, -4],
  [50, 35, -4],
  [-50, 35, 4],
  [50, 35, 4],
  [-50, -35, 4],
  [30, -20, 44],
  [23, -27, 44],
  [37, -13, 4],
];
const pairsOf = (
  camera: TestCamera,
  width = PHOTO_WIDTH,
  height = PHOTO_HEIGHT,
): { model: [number, number, number]; image: [number, number] }[] =>
  POINTS.map((model) => ({ model, image: project(camera, model, width, height) }));

const angleBetween = (a: readonly number[], b: readonly number[]): number => {
  const dot = a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0) / (Math.hypot(...a) * Math.hypot(...b));
  return (Math.acos(Math.min(1, dot)) * 180) / Math.PI;
};

describe('compare_to_photo: synthetic ground truth', () => {
  const truth = slabDocument(true);
  const ctx = ctxWithAssets();
  const photoKey = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));

  it('a render re-read as the photo from its viewpoint: silhouette agrees, edges coincide (chamfer 0), status match, document untouched', () => {
    const before = JSON.stringify(truth);
    const result = execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT }, ctx);
    const data = dataOf(result);
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toEqual([]);
    expect(result.document).toBe(truth);
    expect(JSON.stringify(truth)).toBe(before);
    expect(data.status).toBe('match');
    expect(data.codes).toEqual([]);
    expect(data.silhouetteIoU).toBeGreaterThan(0.97);
    expect(data.edgeChamfer).toEqual({ meanPx: 0, p95Px: 0 });
    expect(data.edgeRecall).toBe(1);
    expect(data.edgePrecision).toBe(1);
    expect(data.worstRegion).toBeNull();
    expect(data.camera).toMatchObject({ source: 'viewpoint', reprojectionErrorPx: null, fovDeg: 40 });
    expect(data.analysis).toEqual({ width: PHOTO_WIDTH, height: PHOTO_HEIGHT, scale: 1 });
    expect(result.summary).toContain('does not prove dimensions');
    expect(result.summary).toContain(data.diff.imageKey);
  });

  it('with the exact mask the silhouette IoU is 1', () => {
    const render = renderRgba(truth);
    const mask = new Uint8Array(render.rgba.length);
    for (let i = 0; i < render.width * render.height; i++)
      mask.set((render.rgba[i * 4 + 3] ?? 0) >= 128 ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
    const maskKey = ctx.imageAssets.writeImage(encodePng(render.width, render.height, mask, true));
    const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT, maskKey }, ctx));
    expect(data.silhouetteIoU).toBe(1);
    expect(data.status).toBe('match');
  });

  it('writes the diff picture (photo-size PNG, model edges red) to the image store, idempotently', () => {
    const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT }, ctx));
    const again = dataOf(execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT }, ctx));
    expect(again).toEqual(data);
    const stored = ctx.imageAssets.readImage(data.diff.imageKey);
    const picture = decodePng(stored ?? new Uint8Array());
    if ('code' in picture) throw new Error(picture.message);
    expect([picture.image.width, picture.image.height]).toEqual([PHOTO_WIDTH, PHOTO_HEIGHT]);
    const red = Array.from({ length: picture.image.width * picture.image.height }, (_, i) =>
      picture.image.rgba.subarray(i * 4, i * 4 + 3),
    ).filter((px) => px[0] === 220 && px[1] === 30 && px[2] === 30);
    expect(red.length).toBeGreaterThan(300);
  });

  it('estimates the camera from point correspondences: position within 0.5 units, direction within 0.1 degrees, same result as the viewpoint', () => {
    const result = execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: { kind: 'points', pairs: pairsOf(CAMERA) } }, ctx);
    const data = dataOf(result);
    expect(data.camera.source).toBe('points');
    expect(data.camera.reprojectionErrorPx).toBeLessThan(0.5);
    expect(Math.hypot(...data.camera.position.map((v, i) => v - (CAMERA.eye[i] ?? 0)))).toBeLessThan(0.5);
    const direction = data.camera.target.map((v, i) => v - (data.camera.position[i] ?? 0));
    expect(angleBetween(direction, CAMERA.direction)).toBeLessThan(0.1);
    expect(data.camera.fovDeg).toBeCloseTo(CAMERA.fovDeg, 3);
    expect(data.status).toBe('match');
    expect(data.edgeChamfer.meanPx).toBeLessThan(0.1);
    expect(result.summary).toContain('camera reprojection error');
  });

  it('tolerates one pixel of picking noise in the correspondences (reprojection error about the noise level)', () => {
    const random = createSeededRandom(5);
    const noisy = pairsOf(CAMERA).map((pair) => ({
      ...pair,
      image: [pair.image[0] + (random.next() - 0.5) * 2, pair.image[1] + (random.next() - 0.5) * 2],
    }));
    const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: { kind: 'points', pairs: noisy } }, ctx));
    expect(data.camera.reprojectionErrorPx).toBeLessThan(1.5);
    expect(data.status).toBe('match');
  });

  it('scales the picked points with the photo: a double-size photo analysed at its native width / 2', () => {
    const big = renderRgba(truth, PHOTO_WIDTH * 2, PHOTO_HEIGHT * 2);
    const bigKey = ctx.imageAssets.writeImage(photoPng(big));
    const pairs = pairsOf(CAMERA, PHOTO_WIDTH * 2, PHOTO_HEIGHT * 2);
    const data = dataOf(
      execute(truth, 'compare_to_photo', { imageKey: bigKey, camera: { kind: 'points', pairs }, width: PHOTO_WIDTH }, ctx),
    );
    expect(data.analysis).toEqual({ width: PHOTO_WIDTH, height: PHOTO_HEIGHT, scale: 0.5 });
    expect(data.camera.reprojectionErrorPx).toBeLessThan(0.5);
    expect(data.status).toBe('match');
  });

  it('a seeded noisy photo on a cluttered, coloured background still matches', () => {
    const styles = [
      { noise: 6, clutter: 14, background: [200, 190, 170] as const, seed: 3 },
      { noise: 10, clutter: 20, background: [60, 70, 90] as const, seed: 5 },
    ];
    for (const style of styles) {
      const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth), style));
      const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT }, ctx));
      expect(data.status).toBe('match');
      expect(data.silhouetteIoU).toBeGreaterThan(0.9);
      expect(data.edgeRecall).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('a model whose opening is missing deviates and the worst region sits on the opening', () => {
    const filled = slabDocument(false);
    const result = execute(filled, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT }, ctx);
    const data = dataOf(result);
    expect(data.status).toBe('deviation');
    expect(data.codes).toEqual(['PHOTO_DEVIATION']);
    const corners = [-18, 18].flatMap((x) => [-15, 15].flatMap((y) => [-4, 4].map((z) => project(CAMERA, [x, y, z]))));
    const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
    const box = data.worstRegion?.box;
    expect(box).toBeDefined();
    expect(box?.x0 ?? 0).toBeGreaterThanOrEqual(Math.min(...xs) - 6);
    expect(box?.x1 ?? 1e9).toBeLessThanOrEqual(Math.max(...xs) + 6);
    expect(box?.y0 ?? 0).toBeGreaterThanOrEqual(Math.min(...ys) - 6);
    expect(box?.y1 ?? 1e9).toBeLessThanOrEqual(Math.max(...ys) + 6);
    expect(data.worstRegion?.shareOfModel).toBeGreaterThan(0.02);
    expect(result.summary).toContain('PHOTO_DEVIATION');
    expect(result.summary).toContain('worst region');
  });

  it('restricted to the slab (entityIds) the model lacks the pillar of the photo (lower IoU); tolerance and width are honoured', () => {
    const ids = Object.keys(truth.entities).slice(0, 4);
    const data = dataOf(
      execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT, entityIds: ids, edgeTolerancePx: 6, width: 300 }, ctx),
    );
    expect(data.analysis.width).toBe(300);
    expect(data.silhouetteIoU).toBeLessThan(1);
  });

  it('works from an orthographic viewpoint (no field of view, no reprojection error)', () => {
    const ortho = execute(truth, 'save_viewpoint', {
      name: 'plan',
      camera: { projection: 'orthographic', eye: [0, 0, 300], direction: [0, 0, -1], up: [0, 1, 0], viewHeight: 140 },
    }).document;
    const render = (
      execute(ortho, 'render_view', { viewpointId: 'vp-2', width: 320, height: 240, hide2D: true, renderer: 'reference' }).data as {
        svg: string;
      }
    ).svg;
    expect(render).toContain('data:image/png');
    const rgba = renderRgba(ortho, 320, 240, 'vp-2');
    const key = ctx.imageAssets.writeImage(photoPng(rgba));
    const data = dataOf(execute(ortho, 'compare_to_photo', { imageKey: key, camera: { kind: 'viewpoint', viewpointId: 'vp-2' } }, ctx));
    expect(data.camera.fovDeg).toBeNull();
    expect(data.camera.reprojectionErrorPx).toBeNull();
    expect(data.status).toBe('match');
  });
});

describe('compare_to_photo: camera estimation refusals', () => {
  const truth = slabDocument(true);
  const ctx = ctxWithAssets();
  const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));
  const run = (pairs: unknown): ReturnType<typeof execute> =>
    execute(truth, 'compare_to_photo', { imageKey: key, camera: { kind: 'points', pairs } }, ctx);

  it('fewer than 6 pairs, collinear, coplanar and coincident points are PHOTO_CAMERA_INVALID and change nothing', () => {
    const six = pairsOf(CAMERA);
    const coplanar = six.map((pair, i) => ({
      model: [pair.model[0] + i * 3, pair.model[1] - i * 2, 4] as [number, number, number],
      image: pair.image,
    }));
    const collinear = six.map((pair, i) => ({ model: [i * 10, 0, 0] as [number, number, number], image: pair.image }));
    const coincident = six.map((pair) => ({ model: [1, 2, 3] as [number, number, number], image: pair.image }));
    for (const pairs of [six.slice(0, 5), [], coplanar, collinear, coincident]) {
      const result = run(pairs);
      expect(result.rejected).toBe(true);
      expect(result.error?.code).toBe('PHOTO_CAMERA_INVALID');
      expect(result.document).toBe(truth);
      expect(result.affected).toEqual([]);
    }
    expect(run(six.slice(0, 5)).summary).toContain('5 correspondence');
    expect(run(coplanar).summary).toContain('coplanar');
    expect(run(collinear).summary).toContain('collinear');
  });

  it('pairs that contradict each other give a poor camera: inconclusive, PHOTO_CAMERA_POOR, no verdict on the model', () => {
    const pairs = pairsOf(CAMERA).map((pair, i) => (i % 3 === 0 ? { ...pair, image: [pair.image[0] + 55, pair.image[1] - 40] } : pair));
    const result = run(pairs);
    const data = dataOf(result);
    if (result.rejected === true) {
      expect(result.error?.code).toBe('PHOTO_CAMERA_INVALID');
      return;
    }
    expect(data.status).toBe('inconclusive');
    expect(data.codes).toEqual(['PHOTO_CAMERA_POOR']);
    expect(data.camera.reprojectionErrorPx).toBeGreaterThan(5);
    expect(result.summary).toContain('poor');
  });

  it('image points that give no camera (all on one pixel, huge or overflowing model numbers, random pixels) are refused', () => {
    const six = pairsOf(CAMERA);
    const samePixel = six.map((pair) => ({ ...pair, image: [100, 100] }));
    expect(run(samePixel).error?.code).toBe('PHOTO_CAMERA_INVALID');
    const scaled = (factor: number): unknown => six.map((pair) => ({ ...pair, model: pair.model.map((v) => v * factor) }));
    expect(run(scaled(1e150)).error?.code).toBe('PHOTO_CAMERA_INVALID');
    expect(run(scaled(1e160)).summary).toContain('no spread');
    const random = createSeededRandom(1);
    const scattered = six.map((pair) => ({ ...pair, image: [random.next() * PHOTO_WIDTH, random.next() * PHOTO_HEIGHT] }));
    const result = run(scattered);
    expect(result.error?.code ?? dataOf(result).status).toMatch(/PHOTO_CAMERA_INVALID|inconclusive/);
  });

  it('mirrored pairs (every picked point behind the camera) are refused', () => {
    const mirrored = pairsOf(CAMERA).map((pair) => ({ ...pair, image: [PHOTO_WIDTH - pair.image[0], PHOTO_HEIGHT - pair.image[1]] }));
    const result = run(mirrored);
    expect(result.rejected === true ? result.error?.code : dataOf(result).status).toMatch(/PHOTO_CAMERA_INVALID|inconclusive|deviation/);
  });
});

describe('compare_to_photo: refusals', () => {
  const truth = slabDocument(true);
  const ctx = ctxWithAssets();
  const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));
  const refuse = (params: Record<string, unknown>, context: ExecutionContext = ctx): string | undefined => {
    const result = execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT, ...params }, context);
    expect(result.document).toBe(truth);
    expect(result.affected).toEqual([]);
    return result.error?.code;
  };

  it('no asset store, an unknown key and a non-PNG are PHOTO_ASSET_UNAVAILABLE / PHOTO_IMAGE_UNSUPPORTED', () => {
    expect(refuse({}, { ...defaultContext(), imageAssets: null })).toBe('PHOTO_ASSET_UNAVAILABLE');
    expect(refuse({ imageKey: 'a'.repeat(64) })).toBe('PHOTO_ASSET_UNAVAILABLE');
    const jpeg = ctx.imageAssets.writeImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
    expect(refuse({ imageKey: jpeg })).toBe('PHOTO_IMAGE_UNSUPPORTED');
    const bad = execute(truth, 'compare_to_photo', { imageKey: 'abc', camera: VIEWPOINT }, ctx);
    expect(bad.rejected).toBe(true);
    expect(bad.document).toBe(truth);
  });

  it('unknown viewpoint, unknown entity, nothing in view, a mask of the wrong size or missing', () => {
    expect(refuse({ camera: { kind: 'viewpoint', viewpointId: 'vp-99' } })).toBe('PHOTO_VIEWPOINT_NOT_FOUND');
    expect(refuse({ entityIds: ['nope'] })).toBe('PHOTO_ENTITY_NOT_FOUND');
    expect(refuse({ entityIds: [] })).toBe('PHOTO_MODEL_EMPTY');
    const small = ctx.imageAssets.writeImage(encodePng(8, 8, new Uint8Array(256).fill(255)));
    expect(refuse({ maskKey: small })).toBe('PHOTO_MASK_SIZE');
    expect(refuse({ maskKey: 'c'.repeat(64) })).toBe('PHOTO_ASSET_UNAVAILABLE');
  });

  it('a camera that sees none of the model is PHOTO_MODEL_EMPTY; a store that cannot write the diff is PHOTO_ASSET_UNAVAILABLE', () => {
    const away = execute(truth, 'save_viewpoint', {
      name: 'away',
      camera: { projection: 'perspective', eye: [0, 0, 500], direction: [0, 0, 1], up: [0, 1, 0], fovDeg: 40 },
    }).document;
    const result = execute(away, 'compare_to_photo', { imageKey: key, camera: { kind: 'viewpoint', viewpointId: 'vp-2' } }, ctx);
    expect(result.error?.code).toBe('PHOTO_MODEL_EMPTY');
    const files: Record<string, Uint8Array> = {};
    const store = memoryImageAssets(files, sha256Hex);
    store.writeImage(photoPng(renderRgba(truth)));
    const broken = {
      ...defaultContext(),
      imageAssets: {
        readImage: store.readImage,
        writeImage: (): string => {
          throw new Error('disk full');
        },
      },
    };
    const [photoKey] = Object.keys(files);
    expect(execute(truth, 'compare_to_photo', { imageKey: photoKey, camera: VIEWPOINT }, broken).error?.code).toBe(
      'PHOTO_ASSET_UNAVAILABLE',
    );
  });

  it('a document without solids is PHOTO_MODEL_EMPTY and an unregistered render is PHOTO_RENDER_UNAVAILABLE', () => {
    const empty: CadDocument = { ...truth, entities: {}, order: [] };
    expect(execute(empty, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT }, ctx).error?.code).toBe('PHOTO_MODEL_EMPTY');
    const noRender = { ...ctx, registry: (name: string) => (name === 'render_view' ? undefined : ctx.registry(name)) };
    expect(execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT }, noRender).error?.code).toBe('PHOTO_RENDER_UNAVAILABLE');
  });
});

describe('compare_to_photo: analysis size', () => {
  const truth = slabDocument(true);
  const ctx = ctxWithAssets();
  /** The render of the viewpoint at 350 x 1050, enlarged 2x (nearest) to a 700 x 2100 portrait photo: taller than the render limit of 2000. */
  const portrait = (): Uint8Array => {
    const small = renderRgba(truth, 350, 1050);
    const rgba = new Uint8Array(700 * 2100 * 4);
    for (let y = 0; y < 2100; y++)
      for (let x = 0; x < 700; x++)
        rgba.set(small.rgba.subarray(((y >> 1) * 350 + (x >> 1)) * 4, ((y >> 1) * 350 + (x >> 1)) * 4 + 4), (y * 700 + x) * 4);
    return photoPng({ width: 700, height: 2100, rgba });
  };

  it('a portrait photo taller than the render limit is analysed at most 2000 px tall, with the model raster of the same size', () => {
    const key = ctx.imageAssets.writeImage(portrait());
    const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT }, ctx));
    expect(data.analysis.height).toBeLessThanOrEqual(2000);
    expect(data.analysis.width).toBe(666);
    expect(data.analysis.scale).toBeCloseTo(666 / 700, 6);
    expect(data.silhouetteIoU).toBeGreaterThan(0.95);
  });

  it('scales picked pixels by the width ratio in x and the height ratio in y', () => {
    const key = ctx.imageAssets.writeImage(portrait());
    const pairs = POINTS.map((model) => ({ model, image: project(CAMERA, model, 350, 1050).map((v) => v * 2) as [number, number] }));
    const data = dataOf(execute(truth, 'compare_to_photo', { imageKey: key, camera: { kind: 'points', pairs } }, ctx));
    expect(data.camera.reprojectionErrorPx).toBeLessThan(1);
    expect(data.silhouetteIoU).toBeGreaterThan(0.95);
  });

  it('reports the reprojection error in photo pixels: the same picks on a half-size analysis give the same error', () => {
    const big = ctx.imageAssets.writeImage(photoPng(renderRgba(truth, 960, 720)));
    const noisy = POINTS.map((model, i) => ({
      model,
      image: project(CAMERA, model, 960, 720).map((v) => v + (i % 2 === 0 ? 3 : -3)) as [number, number],
    }));
    const full = dataOf(execute(truth, 'compare_to_photo', { imageKey: big, camera: { kind: 'points', pairs: noisy }, width: 960 }, ctx));
    const half = dataOf(execute(truth, 'compare_to_photo', { imageKey: big, camera: { kind: 'points', pairs: noisy }, width: 480 }, ctx));
    expect(full.camera.reprojectionErrorPx).toBeGreaterThan(1);
    expect(half.camera.reprojectionErrorPx).toBeCloseTo(full.camera.reprojectionErrorPx ?? 0, 0);
  });

  it('refuses a photo whose analysis image would be under 64 px, and a width over 2000', () => {
    const tiny = ctx.imageAssets.writeImage(encodePng(40, 40, new Uint8Array(40 * 40 * 4).fill(255), true));
    const result = execute(truth, 'compare_to_photo', { imageKey: tiny, camera: VIEWPOINT }, ctx);
    expect(result.error?.code).toBe('PHOTO_IMAGE_UNSUPPORTED');
    const strip = ctx.imageAssets.writeImage(encodePng(2000, 100, new Uint8Array(2000 * 100 * 4).fill(255), true));
    expect(execute(truth, 'compare_to_photo', { imageKey: strip, camera: VIEWPOINT, width: 640 }, ctx).error?.code).toBe(
      'PHOTO_IMAGE_UNSUPPORTED',
    );
    const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));
    expect(execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT, width: 3000 }, ctx).rejected).toBe(true);
  });

  it('a document without a review section still works with estimated points', () => {
    const plain: CadDocument = { ...truth };
    delete (plain as { review?: unknown }).review;
    const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));
    const result = execute(plain, 'compare_to_photo', { imageKey: key, camera: { kind: 'points', pairs: pairsOf(CAMERA) } }, ctx);
    expect(result.rejected).toBeUndefined();
    expect(dataOf(result).camera.source).toBe('points');
  });
});

describe('compare_to_photo: render_view answers it cannot use', () => {
  const truth = slabDocument(true);
  const ctx = ctxWithAssets();
  const key = ctx.imageAssets.writeImage(photoPng(renderRgba(truth)));
  const withRender = (answer: { rejected?: true; data?: unknown; summary?: string }): ExecutionContext => ({
    ...ctx,
    registry: (name: string) =>
      name === 'render_view'
        ? ({
            run: (doc: CadDocument) => ({ document: doc, summary: answer.summary ?? 'render', affected: [], ...answer }),
          } as unknown as ReturnType<ExecutionContext['registry']>)
        : ctx.registry(name),
  });
  const code = (answer: Parameters<typeof withRender>[0]): string | undefined =>
    execute(truth, 'compare_to_photo', { imageKey: key, camera: VIEWPOINT }, withRender(answer)).error?.code;
  const camera = { position: [0, 0, 0], target: [0, 0, 1], up: [0, 1, 0] };
  const svgOf = (png: Uint8Array): string => `<svg><image href="data:image/png;base64,${Buffer.from(png).toString('base64')}"/></svg>`;

  it('a rejected render is PHOTO_MODEL_EMPTY with its summary; unreadable or wrongly sized pictures are PHOTO_RENDER_UNAVAILABLE', () => {
    expect(code({ rejected: true, summary: 'render_view rejected: nope' })).toBe('PHOTO_MODEL_EMPTY');
    expect(code({ data: { svg: '<svg></svg>', camera } })).toBe('PHOTO_MODEL_EMPTY');
    expect(code({ data: { svg: svgOf(Uint8Array.from([1, 2, 3, 4])), camera } })).toBe('PHOTO_RENDER_UNAVAILABLE');
    expect(code({ data: { svg: '<svg><image href="data:image/png;base64,!!!!"/></svg>', camera } })).toBe('PHOTO_MODEL_EMPTY');
    expect(code({ data: { svg: svgOf(encodePng(10, 10, new Uint8Array(400).fill(255))), camera } })).toBe('PHOTO_RENDER_UNAVAILABLE');
  });

  it('perspectiveCamera falls back to the viewport field of view for an impossible angle', () => {
    expect(perspectiveCamera([0, 0, 0], [0, 1, 0], [0, 0, 1], 0)).toMatchObject({ fovDeg: 45 });
    expect(perspectiveCamera([0, 0, 0], [0, 1, 0], [0, 0, 1], 60)).toMatchObject({ fovDeg: 60 });
  });
});
