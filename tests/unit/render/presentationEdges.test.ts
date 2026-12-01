/** VIZ1-a: the presentation stage on hand-built buffers and scenes: shadow rasteriser edge cases, strips of one surface, palette and light corners. */
import { describe, expect, it } from 'vitest';
import type { RasterScene } from '@core/model/raster';
import { rasterScenePixels } from '@core/commands/render/raster';
import { occlusionField } from '@core/commands/render/presentationPixels';
import { value } from '@core/commands/render/rasterBuffers';
import { gradientBackdrop, presentationBase } from '@core/commands/render/presentationLook';
import { contactShadowLoops } from '@core/commands/render/presentationScene';
import { highlight } from '@core/commands/render/blinnPhong';
import type { Polygon3D } from '@core/commands/render/types';
import { shadowScene, EDGE_RINGS, type ShadowRing } from '../../helpers/presentationShadowScene';

const alphaAt = (rgba: Uint8Array, x: number, y: number): number => rgba[(y * 16 + x) * 4 + 3] ?? 0;
const covered = (scene: RasterScene): number => rasterScenePixels(scene).filter((a, i) => i % 4 === 3 && a > 0).length;

describe('contact-shadow rasteriser edge cases', () => {
  it('draws loops partly off-screen, a square with horizontal edges and ignores a 0-count and a far-off loop', () => {
    const scene = shadowScene(EDGE_RINGS);
    const rgba = rasterScenePixels(scene);
    expect(rasterScenePixels(scene)).toEqual(rgba);
    expect(alphaAt(rgba, 12, 10)).toBeGreaterThan(0);
    expect(alphaAt(rgba, 14, 9)).toBeGreaterThan(0);
    expect(alphaAt(rgba, 1, 8)).toBe(0);
    expect(covered(scene)).toBeGreaterThan(covered(shadowScene([])));
    const nothing = shadowScene([], { shadowOpacity: 0 });
    expect(covered(shadowScene(EDGE_RINGS, { shadowOpacity: 0 }))).toBe(covered(nothing));
  });

  it('no shadow when every loop is empty or entirely beyond one side of the image', () => {
    const base = covered(shadowScene([]));
    const square = (x: number, y: number): ShadowRing => [
      [x, y],
      [x + 6, y],
      [x + 6, y + 4],
      [x, y + 4],
    ];
    for (const rings of [[[]], [square(-20, 6)], [square(6, -20)], [square(80, 6)], [square(6, 60)]] as ShadowRing[][])
      expect(covered(shadowScene(rings))).toBe(base);
  });

  it('a loop that straddles the image border and a degenerate one still draw without error', () => {
    const edge: ShadowRing = [
      [26, 14],
      [60, 14],
      [60, 40],
      [26, 40],
    ];
    const sliver: ShadowRing = [
      [4, 18],
      [12, 18],
      [12, 18],
    ];
    expect(covered(shadowScene([edge, sliver]))).toBeGreaterThan(covered(shadowScene([])));
  });
});

describe('ambient occlusion on thin strips of one surface', () => {
  it('a tilted plane drawn as 1-px alternating faces of one owner and normal gets no self-occlusion', () => {
    const size = 48;
    const face = new Int32Array(size * size);
    const depth = new Float32Array(size * size);
    for (let y = 0; y < size; y += 1)
      for (let x = 0; x < size; x += 1) {
        face[y * size + x] = x % 2;
        depth[y * size + x] = 500 + 0.3 * x - 0.2 * y;
      }
    const faces = Float64Array.from([200, 200, 200, 0, 0, 1, 0, 0, 200, 200, 200, 0, 0, 1, 0, 0]);
    const scene = shadowScene([]);
    const look = scene.look as NonNullable<RasterScene['look']>;
    const strips: RasterScene = { ...scene, width: size, height: size, samples: 1, faces, look: { ...look, aoRadius: 8 } };
    expect(
      Math.max(...occlusionField(strips, strips.look as NonNullable<RasterScene['look']>, { width: size, height: size, depth, face })),
    ).toBeLessThan(1e-3);
  });
});

describe('palette, gradient and light corners', () => {
  it('a black part is lifted to the 0.55 neutral grey; a white one is capped at 0.85', () => {
    const look = { accentIds: new Set<string>(), keepColourIds: new Set<string>(), accentColor: '#d9480f', contactShadow: true };
    const black = presentationBase(look, 'a', [0, 0, 0], [0, 0, 0]);
    expect(black.every((c) => Math.abs(c - 0.55 * 255) < 1e-9)).toBe(true);
    const white = presentationBase(look, 'a', [255, 255, 255], [0, 0, 0]);
    expect(white.every((c) => Math.abs(c - 0.85 * 255) < 1e-9)).toBe(true);
    expect(presentationBase(look, undefined, [10, 20, 30], [1, 2, 3])[0]).toBeGreaterThan(0);
  });

  it('a gradient one row high is the top colour; a taller one runs from top to bottom', () => {
    expect(Array.from(gradientBackdrop(2, 1))).toEqual([244, 245, 247, 244, 245, 247]);
    const tall = gradientBackdrop(1, 3);
    expect(Array.from(tall.slice(0, 3))).toEqual([244, 245, 247]);
    expect(Array.from(tall.slice(6, 9))).toEqual([197, 202, 211]);
  });

  it('buffer reads outside a scene array are 0', () => {
    expect(value(new Float64Array([4]), 0)).toBe(4);
    expect(value(new Float64Array([4]), 9)).toBe(0);
  });

  it('contact shadows: no 3D parts, or a projection that clips every footprint, give no loops', () => {
    const square = (owner: string): Polygon3D => ({
      verts: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 3, 0],
        [0, 3, 0],
      ],
      owner,
      depth: 0,
      color: '#ffffff',
      normal: [0, 0, 1],
      stroke: false,
    });
    const project = (verts: readonly (readonly [number, number, number])[]): [number, number, number][] =>
      verts.map(([x, y, z]) => [x, y, z]);
    expect(contactShadowLoops([], project)).toEqual([]);
    expect(contactShadowLoops([square('a')], () => [])).toEqual([]);
    expect(contactShadowLoops([square('a'), square('b')], project)).toHaveLength(2);
  });

  it('the highlight is 0 when the light is opposite the eye, and a roughness of 0 gives the sharpest lobe', () => {
    expect(highlight([0, 0, 1], [0, 0, 1], { roughness: 0.4, metalness: 0 }, [0, 0, -1])).toBe(0);
    const sharp = highlight([0, 0, 1], [0, 0, 1], { roughness: 0, metalness: 0 }, [0, 0, 1]);
    expect(sharp).toBeCloseTo(0.04, 12);
    expect(highlight([0, 0, 1], [0, 0, 1], { roughness: 0, metalness: 0 }, [0, 0.2, 1])).toBeLessThan(sharp);
  });
});
