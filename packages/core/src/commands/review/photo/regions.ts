import { sample } from '../../../lib/sample';
/** Connected components of a binary image (4-neighbourhood), for the photo review: foreground clean-up and the worst mismatch region. */

export interface PixelBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface Components {
  /** Component index per pixel (0-based), -1 where the mask is 0. */
  readonly labels: Int32Array;
  /** Pixel count per component. */
  readonly areas: readonly number[];
  /** Inclusive bounding box per component. */
  readonly boxes: readonly PixelBox[];
}

/** Labels the 4-connected components of the pixels of `mask` that are non-zero, in raster order. @pure */
export function labelComponents(mask: Uint8Array, width: number, height: number): Components {
  const labels = new Int32Array(width * height).fill(-1);
  const areas: number[] = [];
  const boxes: PixelBox[] = [];
  const stack = new Int32Array(width * height);
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] === 0 || sample(labels, start) >= 0) continue;
    const label = areas.length;
    let [area, x0, y0, x1, y1] = [0, width, height, 0, 0];
    let top = 0;
    stack[top++] = start;
    labels[start] = label;
    while (top > 0) {
      const index = sample(stack, --top);
      const [x, y] = [index % width, Math.floor(index / width)];
      area++;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      const next = [
        x > 0 ? index - 1 : -1,
        x < width - 1 ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y < height - 1 ? index + width : -1,
      ];
      for (const n of next) {
        if (n < 0 || mask[n] === 0 || sample(labels, n) >= 0) continue;
        labels[n] = label;
        stack[top++] = n;
      }
    }
    areas.push(area);
    boxes.push({ x0, y0, x1, y1 });
  }
  return { labels, areas, boxes };
}

/** The largest component (first on ties) with its area and box, or null for an empty mask. @pure */
export function largestComponent(mask: Uint8Array, width: number, height: number): { area: number; box: PixelBox } | null {
  const { areas, boxes } = labelComponents(mask, width, height);
  let best = -1;
  areas.forEach((area, index) => void (best < 0 || area > sample(areas, best) ? (best = index) : undefined));
  const box = boxes[best];
  return box === undefined ? null : { area: sample(areas, best), box };
}
