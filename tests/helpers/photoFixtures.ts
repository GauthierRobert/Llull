/** Fixtures of the compare_to_photo tests: a "photo" made from llull's own render with a known camera, seeded noise and clutter. */

import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { base64ToUint8Array } from '@lib/base64';
import { encodePng } from '@lib/png';
import { decodePng, type DecodedImage } from '@lib/pngDecode';
import { createSeededRandom } from '@lib/seededRandom';
import { sha256Hex } from '@lib/sha256';
import { memoryImageAssets } from './imageHeaderFixtures';

export const PHOTO_WIDTH = 480;
export const PHOTO_HEIGHT = 360;

export interface TestCamera {
  readonly eye: [number, number, number];
  readonly direction: [number, number, number];
  readonly up: [number, number, number];
  readonly fovDeg: number;
}

export const CAMERA: TestCamera = { eye: [60, -90, 160], direction: [-60, 90, -160], up: [0, 0, 1], fovDeg: 40 };

const sub = (a: readonly number[], b: readonly number[]): number[] => a.map((v, i) => v - (b[i] ?? 0));
const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((s, v, i) => s + v * (b[i] ?? 0), 0);
const cross = (a: readonly number[], b: readonly number[]): number[] => [
  (a[1] ?? 0) * (b[2] ?? 0) - (a[2] ?? 0) * (b[1] ?? 0),
  (a[2] ?? 0) * (b[0] ?? 0) - (a[0] ?? 0) * (b[2] ?? 0),
  (a[0] ?? 0) * (b[1] ?? 0) - (a[1] ?? 0) * (b[0] ?? 0),
];
const unit = (a: readonly number[]): number[] => a.map((v) => v / Math.hypot(...a));

/** Independent pinhole projection of a model point (pixels, y down) for the test camera, written from the camera definition. */
export function project(camera: TestCamera, point: readonly number[], width = PHOTO_WIDTH, height = PHOTO_HEIGHT): [number, number] {
  const forward = unit(camera.direction);
  const right = unit(cross(forward, camera.up));
  const up = cross(right, forward);
  const d = sub(point, camera.eye);
  const focal = height / 2 / Math.tan((camera.fovDeg * Math.PI) / 360);
  const depth = dot(d, forward);
  return [width / 2 + (focal * dot(d, right)) / depth, height / 2 - (focal * dot(d, up)) / depth];
}

/** A slab 100 x 70 x 8 (box), optionally with a 36 x 30 rectangular opening made of four boxes, plus a small pillar for depth. */
export function slabDocument(withOpening: boolean): CadDocument {
  let doc: CadDocument = createEmptyDocument();
  const box = (size: [number, number, number], position: [number, number, number]): void => {
    doc = execute(doc, 'add_box', { size, position, color: '#c0c8d8' }).document;
  };
  if (withOpening) {
    box([100, 20, 8], [0, -25, 0]);
    box([100, 20, 8], [0, 25, 0]);
    box([32, 30, 8], [-34, 0, 0]);
    box([32, 30, 8], [34, 0, 0]);
  } else box([100, 70, 8], [0, 0, 0]);
  box([14, 14, 40], [30, -20, 24]);
  return execute(doc, 'save_viewpoint', { name: 'photo', camera: { projection: 'perspective', ...CAMERA } }).document;
}

export const ctxWithAssets = (): ReturnType<typeof defaultContext> & { imageAssets: ReturnType<typeof memoryImageAssets> } => ({
  ...defaultContext(),
  imageAssets: memoryImageAssets({}, sha256Hex),
});

/** The model render from the viewpoint `vp-1` as RGBA (transparent where no solid). */
export function renderRgba(doc: CadDocument, width = PHOTO_WIDTH, height = PHOTO_HEIGHT, viewpointId = 'vp-1'): DecodedImage {
  const svg = (execute(doc, 'render_view', { viewpointId, width, height, hide2D: true, renderer: 'reference' }).data as { svg: string })
    .svg;
  const base64 = /href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/.exec(svg)?.[1] ?? '';
  const decoded = decodePng(base64ToUint8Array(base64) ?? new Uint8Array());
  if ('code' in decoded) throw new Error(decoded.message);
  return decoded.image;
}

export interface PhotoStyle {
  readonly background?: readonly [number, number, number];
  /** Gaussian noise sigma in grey levels (seeded). */
  readonly noise?: number;
  /** Smooth low-contrast clutter amplitude in grey levels over the background. */
  readonly clutter?: number;
  readonly seed?: number;
}

/** PNG bytes of `render` composited over a background (flat or cluttered) with seeded noise: the synthetic "photo". */
export function photoPng(render: DecodedImage, style: PhotoStyle = {}): Uint8Array {
  const [br, bg, bb] = style.background ?? [255, 255, 255];
  const random = createSeededRandom(style.seed ?? 7);
  const gauss = (): number => Math.sqrt(-2 * Math.log(random.next() + 1e-12)) * Math.cos(2 * Math.PI * random.next());
  const rgba = new Uint8Array(render.width * render.height * 4);
  for (let y = 0; y < render.height; y++)
    for (let x = 0; x < render.width; x++) {
      const i = y * render.width + x;
      const a = (render.rgba[i * 4 + 3] ?? 0) / 255;
      const wave = (style.clutter ?? 0) * (Math.sin(x / 23) * Math.cos(y / 31) + 0.5 * Math.sin((x + y) / 11));
      const bgs = [br, bg, bb].map((c) => c + wave);
      for (let c = 0; c < 3; c++) {
        const value = (render.rgba[i * 4 + c] ?? 0) * a + (bgs[c] ?? 0) * (1 - a) + (style.noise ?? 0) * gauss();
        rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(value)));
      }
      rgba[i * 4 + 3] = 255;
    }
  return encodePng(render.width, render.height, rgba, true);
}
