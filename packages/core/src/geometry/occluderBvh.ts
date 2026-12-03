/**
 * The occluders of a hidden-line view as a 2D bounding-volume hierarchy over the projected front triangles: "is anything in front of this
 * point?" is a vertical ray cast, answered the way a ray tracer answers it. Each node keeps the nearest depth of its subtree, so the walk
 * skips every subtree that lies behind the point (the site ground, the floors under a roof) and visits the nearest subtree first.
 * Replaces a uniform grid: one 3 km ground triangle put a whole plant into each of its cells and the 2D view of an 11 000-solid plant
 * never finished.
 * @invariant `covers` answers exactly what a scan of every triangle with the same per-triangle test answers (the tree only prunes)
 */

import type { Vec2, Vec3 } from '../model/vectors';

/** A front triangle on the sheet with its depths toward the viewer. */
export interface ProjectedTriangle {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly c: Vec2;
  readonly depths: Vec3;
  /** Twice the signed area (barycentric denominator). */
  readonly area2: number;
  /** The nearest depth of the triangle (toward the viewer): no point of it lies in front of this. */
  readonly maxDepth: number;
}

/** Barycentric margin: a point on a triangle's own border is not covered by it. */
const INSIDE_MARGIN = 1e-5;
const LEAF_SIZE = 4;
/** Per triangle: ax ay bx by cx cy d0 d1 d2 area2 maxDepth. */
const STRIDE = 11;

export class OccluderBvh {
  private readonly data: Float64Array;
  /** Per node: minX minY maxX maxY maxDepth. */
  private boxes: Float64Array;
  /** Per node: first child (inner) or first triangle slot (leaf), and child / triangle count; a leaf has a negative count. */
  private links: Int32Array;
  private readonly order: Int32Array;
  private nodeCount = 0;

  constructor(triangles: ReadonlyArray<ProjectedTriangle>) {
    const count = triangles.length;
    this.data = new Float64Array(count * STRIDE);
    const centres = new Float64Array(count * 2);
    triangles.forEach((t, i) => {
      const o = i * STRIDE;
      this.data.set([t.a[0], t.a[1], t.b[0], t.b[1], t.c[0], t.c[1], t.depths[0], t.depths[1], t.depths[2], t.area2, t.maxDepth], o);
      centres[i * 2] = (t.a[0] + t.b[0] + t.c[0]) / 3;
      centres[i * 2 + 1] = (t.a[1] + t.b[1] + t.c[1]) / 3;
    });
    this.order = Int32Array.from({ length: count }, (_, i) => i);
    const capacity = Math.ceil(count / 2) + 1;
    this.boxes = new Float64Array(capacity * 5);
    this.links = new Int32Array(capacity * 2);
    if (count > 0) this.build(centres);
  }

  /** Is there a triangle strictly in front of (`point`, `depth`) whose depth there is not past the cut? */
  covers([x, y]: Vec2, depth: number, tolerance: number, cutDepth: number): boolean {
    if (this.nodeCount === 0) return false;
    const above = depth + tolerance;
    const stack: number[] = [0];
    while (stack.length > 0) {
      const node = stack.pop() as number;
      const b = node * 5;
      const boxes = this.boxes;
      if ((boxes[b + 4] as number) <= above) continue;
      if (x < (boxes[b] as number) || y < (boxes[b + 1] as number) || x > (boxes[b + 2] as number) || y > (boxes[b + 3] as number))
        continue;
      const first = this.links[node * 2] as number;
      const span = this.links[node * 2 + 1] as number;
      if (span >= 0) {
        // Nearest child last: popped first.
        const [p, q] = [first, first + 1];
        if ((boxes[p * 5 + 4] as number) > (boxes[q * 5 + 4] as number)) stack.push(q, p);
        else stack.push(p, q);
        continue;
      }
      for (let slot = first; slot < first - span; slot++) {
        if (this.coversWith(this.order[slot] as number, x, y, above, cutDepth + tolerance)) return true;
      }
    }
    return false;
  }

  private coversWith(triangle: number, x: number, y: number, above: number, cut: number): boolean {
    const d = this.data;
    const o = triangle * STRIDE;
    if ((d[o + 10] as number) <= above) return false;
    const [ax, ay, bx, by, cx, cy] = [
      d[o] as number,
      d[o + 1] as number,
      d[o + 2] as number,
      d[o + 3] as number,
      d[o + 4] as number,
      d[o + 5] as number,
    ];
    const area2 = d[o + 9] as number;
    const wa = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area2;
    if (!(wa > INSIDE_MARGIN)) return false;
    const wb = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area2;
    const wc = 1 - wa - wb;
    if (!(wb > INSIDE_MARGIN && wc > INSIDE_MARGIN)) return false;
    const faceDepth = wa * (d[o + 6] as number) + wb * (d[o + 7] as number) + wc * (d[o + 8] as number);
    return faceDepth > above && faceDepth <= cut;
  }

  /** Top-down build: split the longest axis of the centre bounds at its middle (by count when that leaves a side empty). */
  private build(centres: Float64Array): void {
    const pending: Array<[number, number, number]> = [[this.allocate(), 0, this.order.length]];
    while (pending.length > 0) {
      const [node, start, end] = pending.pop() as [number, number, number];
      this.fitBox(node, start, end);
      if (end - start <= LEAF_SIZE) {
        this.links[node * 2] = start;
        this.links[node * 2 + 1] = -(end - start);
        continue;
      }
      const middle = this.partition(centres, start, end);
      const left = this.allocate();
      const right = this.allocate();
      this.links[node * 2] = left;
      this.links[node * 2 + 1] = 2;
      pending.push([left, start, middle], [right, middle, end]);
    }
    // Children are built after their parent: fold the boxes bottom-up (children always have higher indices).
    for (let node = this.nodeCount - 1; node >= 0; node--) {
      if ((this.links[node * 2 + 1] as number) < 0) continue;
      const first = this.links[node * 2] as number;
      const b = node * 5;
      for (const child of [first, first + 1]) {
        const c = child * 5;
        this.boxes[b] = Math.min(this.boxes[b] as number, this.boxes[c] as number);
        this.boxes[b + 1] = Math.min(this.boxes[b + 1] as number, this.boxes[c + 1] as number);
        this.boxes[b + 2] = Math.max(this.boxes[b + 2] as number, this.boxes[c + 2] as number);
        this.boxes[b + 3] = Math.max(this.boxes[b + 3] as number, this.boxes[c + 3] as number);
        this.boxes[b + 4] = Math.max(this.boxes[b + 4] as number, this.boxes[c + 4] as number);
      }
    }
  }

  private allocate(): number {
    const node = this.nodeCount++;
    if (node * 5 + 5 > this.boxes.length) {
      const boxes = new Float64Array(this.boxes.length * 2);
      boxes.set(this.boxes);
      this.boxes = boxes;
      const links = new Int32Array(this.links.length * 2);
      links.set(this.links);
      this.links = links;
    }
    this.boxes.set([Infinity, Infinity, -Infinity, -Infinity, -Infinity], node * 5);
    return node;
  }

  /** The box of a leaf's triangles (an inner node's box is folded from its children later). */
  private fitBox(node: number, start: number, end: number): void {
    if (end - start > LEAF_SIZE) return;
    const b = node * 5;
    for (let slot = start; slot < end; slot++) {
      const o = (this.order[slot] as number) * STRIDE;
      for (let corner = 0; corner < 3; corner++) {
        const [px, py] = [this.data[o + corner * 2] as number, this.data[o + corner * 2 + 1] as number];
        this.boxes[b] = Math.min(this.boxes[b] as number, px);
        this.boxes[b + 1] = Math.min(this.boxes[b + 1] as number, py);
        this.boxes[b + 2] = Math.max(this.boxes[b + 2] as number, px);
        this.boxes[b + 3] = Math.max(this.boxes[b + 3] as number, py);
      }
      this.boxes[b + 4] = Math.max(this.boxes[b + 4] as number, this.data[o + 10] as number);
    }
  }

  /** Reorders `order[start, end)` around a split and returns the first slot of the right side (strictly inside the range). */
  private partition(centres: Float64Array, start: number, end: number): number {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let slot = start; slot < end; slot++) {
      const i = this.order[slot] as number;
      const [cx, cy] = [centres[i * 2] as number, centres[i * 2 + 1] as number];
      minX = Math.min(minX, cx);
      minY = Math.min(minY, cy);
      maxX = Math.max(maxX, cx);
      maxY = Math.max(maxY, cy);
    }
    const axis = maxX - minX >= maxY - minY ? 0 : 1;
    const split = axis === 0 ? (minX + maxX) / 2 : (minY + maxY) / 2;
    let middle = start;
    for (let slot = start; slot < end; slot++) {
      const i = this.order[slot] as number;
      if ((centres[i * 2 + axis] as number) < split) {
        const swap = this.order[middle] as number;
        this.order[middle] = i;
        this.order[slot] = swap;
        middle++;
      }
    }
    return middle === start || middle === end ? (start + end) >> 1 : middle;
  }
}
