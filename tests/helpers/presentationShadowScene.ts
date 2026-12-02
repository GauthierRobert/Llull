/** Hand-built RasterScene with a presentation look: one filled rectangle and caller-given contact-shadow loops (supersampled pixel coordinates). */
import type { RasterLook, RasterScene } from '@core/model/raster';

export type ShadowRing = readonly (readonly [number, number])[];

/** A 16 x 12 image at 2x supersampling (32 x 24 buffers) with a face over x 8..24, y 4..12 and `rings` as the shadow loops (an empty ring = a 0-count loop). */
export function shadowScene(rings: readonly ShadowRing[], look: Partial<RasterLook> = {}): RasterScene {
  const fill: ShadowRing = [
    [8, 4],
    [24, 4],
    [24, 12],
    [8, 12],
  ];
  const points: number[] = [];
  const loops: number[] = [];
  for (const ring of [fill, ...rings]) {
    loops.push(points.length / 3, ring.length);
    for (const [x, y] of ring) points.push(x, y, ring === fill ? 1 : 0);
  }
  return {
    width: 16,
    height: 12,
    samples: 2,
    projection: 'orthographic',
    depthJump: 1000,
    creaseCos: 0.9,
    faces: Float64Array.from([200, 160, 120, 0, 0, 1, 0, 0]),
    fills: Float64Array.from([0, 0, 1]),
    loops: Float64Array.from(loops),
    points: Float64Array.from(points),
    strokes: new Float64Array(),
    look: {
      version: 1,
      aoRadius: 3,
      aoStrength: 0.6,
      pixelWorld: 1,
      focal: 0,
      outlineRgb: [43, 43, 43],
      edgeWidth: 2,
      silhouetteWidth: 3,
      shadowRgb: [30, 32, 38],
      shadowOpacity: 0.25,
      shadowBlur: 2,
      shadowFirstLoop: 1,
      shadowLoopCount: rings.length,
      ...look,
    },
  };
}

/** Shadow loops that meet every branch of the shadow rasteriser: partly and fully off-screen, a 0-count loop, a square with horizontal edges. */
export const EDGE_RINGS: readonly ShadowRing[] = [
  [
    [-10, -5],
    [10, -5],
    [4, 8],
  ],
  [
    [40, 5],
    [50, 5],
    [45, 10],
  ],
  [],
  [
    [20, 16],
    [30, 16],
    [30, 22],
    [20, 22],
  ],
  [
    [26, 18],
    [40, 18],
    [40, 30],
    [26, 30],
  ],
];
