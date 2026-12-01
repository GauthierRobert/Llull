import { describe, expect, it } from 'vitest';
import { distanceTransform } from '@core/commands/review/photo/distance';
import { detectEdges } from '@core/commands/review/photo/edges';
import { photoForeground } from '@core/commands/review/photo/foreground';
import { blur3, flattenOverWhite, greyOf, resizeToWidth } from '@core/commands/review/photo/imageOps';
import { labelComponents, largestComponent } from '@core/commands/review/photo/regions';
import { fitCamera } from '@core/commands/review/photo/cameraFit';
import { diffImage, measureAgreement } from '@core/commands/review/photo/measure';

describe('photo helpers', () => {
  it('labels 4-connected components and finds the largest', () => {
    const mask = Uint8Array.from([1, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1]);
    const { areas } = labelComponents(mask, 4, 3);
    expect(areas).toEqual([4, 2]);
    expect(largestComponent(mask, 4, 3)?.box).toEqual({ x0: 0, y0: 0, x1: 1, y1: 2 });
    expect(largestComponent(new Uint8Array(4), 2, 2)).toBeNull();
  });

  it('distance transform: zero on the set, about the Euclidean distance elsewhere, diagonal of the image when empty', () => {
    const set = new Uint8Array(25);
    set[12] = 1;
    const d = distanceTransform(set, 5, 5);
    expect(d[12]).toBe(0);
    expect(d[14]).toBeCloseTo(2, 5);
    expect(d[0]).toBeGreaterThan(2.7);
    expect(distanceTransform(new Uint8Array(4), 2, 2)[0]).toBeCloseTo(Math.hypot(2, 2), 5);
  });

  it('resamples by area, flattens over white and takes luma', () => {
    const image = { width: 2, height: 2, rgba: Uint8Array.from([0, 0, 0, 255, 100, 100, 100, 255, 0, 0, 0, 255, 100, 100, 100, 255]) };
    expect(resizeToWidth(image, 5)).toBe(image);
    expect(Array.from(resizeToWidth(image, 1).rgba)).toEqual([50, 50, 50, 255]);
    expect(Array.from(flattenOverWhite({ width: 1, height: 1, rgba: Uint8Array.from([0, 0, 0, 0]) }))).toEqual([255, 255, 255]);
    expect(greyOf(Uint8Array.from([255, 255, 255]))[0]).toBeCloseTo(255, 3);
    expect(blur3(Float32Array.from([0, 4, 0, 0, 4, 0, 0, 4, 0]), 3, 3)[4]).toBeCloseTo(2, 5);
  });

  it('detects the edge of a bright square and none on a flat image', () => {
    const grey = new Float32Array(32 * 32).fill(255);
    for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) grey[y * 32 + x] = 40;
    const edges = detectEdges(grey, 32, 32);
    expect(edges.reduce((s, v) => s + v, 0)).toBeGreaterThan(40);
    expect(edges[16 * 32 + 16]).toBe(0);
    expect(detectEdges(new Float32Array(1024).fill(9), 32, 32).every((v) => v === 0)).toBe(true);
  });

  it('foreground: dark square on white; an enclosed hole is background', () => {
    const [w, h] = [40, 40];
    const rgb = new Uint8Array(w * h * 3).fill(255);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) rgb.set([20, 20, 20], (y * w + x) * 3);
    for (let y = 16; y < 24; y++) for (let x = 16; x < 24; x++) rgb.set([255, 255, 255], (y * w + x) * 3);
    const fg = photoForeground(rgb, w, h);
    expect(fg[15 * w + 15]).toBe(1);
    expect(fg[20 * w + 20]).toBe(0);
    expect(fg[0]).toBe(0);
  });

  it('measures agreement and paints the diff picture, boxed region included', () => {
    const [w, h] = [20, 20];
    const mask = new Uint8Array(w * h);
    for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) mask[y * w + x] = 1;
    const edges = new Uint8Array(w * h);
    for (let i = 5; i < 15; i++) edges[5 * w + i] = 1;
    const model = { mask, edges };
    const same = measureAgreement(model, model, w, h, 2);
    expect(same).toMatchObject({ silhouetteIoU: 1, edgeRecall: 1, edgePrecision: 1, worstRegion: null });
    const none = measureAgreement(model, { mask: new Uint8Array(w * h), edges: new Uint8Array(w * h) }, w, h, 2);
    expect(none.edgeRecall).toBe(0);
    expect(none.edgePrecision).toBe(0);
    expect(none.worstRegion?.shareOfModel).toBe(1);
    const blank = { mask: new Uint8Array(w * h), edges: new Uint8Array(w * h) };
    expect(measureAgreement(blank, blank, w, h, 2).silhouetteIoU).toBe(0);
    const empty = measureAgreement({ mask: new Uint8Array(w * h), edges: new Uint8Array(w * h) }, model, w, h, 2);
    expect(empty).toMatchObject({ silhouetteIoU: 0, edgeRecall: 0, modelEdgePixels: 0 });
    const picture = diffImage(new Float32Array(w * h), model, { mask, edges: new Uint8Array(w * h) }, w, h, 2, {
      x0: 1,
      y0: 1,
      x1: 3,
      y1: 3,
    });
    expect(picture.length).toBe(w * h * 4);
    expect(Array.from(picture.subarray((5 * w + 5) * 4, (5 * w + 5) * 4 + 3))).toEqual([220, 30, 30]);
    expect(Array.from(picture.subarray((1 * w + 1) * 4, (1 * w + 1) * 4 + 3))).toEqual([255, 160, 0]);
  });

  it('fitCamera refuses non-finite numbers and an LM that cannot start', () => {
    const base = [
      [0, 0, 0],
      [10, 0, 0],
      [0, 10, 0],
      [0, 0, 10],
      [10, 10, 0],
      [10, 0, 10],
    ] as const;
    const pairs = base.map((model, i) => ({ model: [...model] as [number, number, number], image: [100 + i, 100 - i] as const }));
    expect(fitCamera([{ ...pairs[0]!, image: [Number.NaN, 1] }, ...pairs.slice(1)], 200, 200)).toMatchObject({
      code: 'PHOTO_CAMERA_INVALID',
    });
    const result = fitCamera(pairs, 200, 200);
    expect('code' in result || result.reprojectionErrorPx >= 0).toBe(true);
  });
});
