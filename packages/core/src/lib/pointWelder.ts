/**
 * Welds 3D points snapped to a grid of `unit` into dense integer ids: two points get the same id exactly when their `quantizedKey` strings
 * are equal (each coordinate rounded to a multiple of `unit`), without building a string per point. An open-addressing table over the
 * rounded coordinates (kept as float64: a far solid with a fine unit rounds past int32); a 650 000-edge plant spent 18 s in string keys.
 */

const EMPTY = -1;

export class PointWelder {
  private readonly unit: number;
  private coords: Float64Array;
  private slots: Int32Array;
  private mask: number;
  private count = 0;

  constructor(unit: number, expectedPoints = 64) {
    this.unit = unit;
    let capacity = 16;
    while (capacity < expectedPoints * 2) capacity *= 2;
    this.slots = new Int32Array(capacity).fill(EMPTY);
    this.mask = capacity - 1;
    this.coords = new Float64Array(Math.max(expectedPoints, 8) * 3);
  }

  /** Points welded so far (ids are 0 .. size - 1, in first-seen order). */
  get size(): number {
    return this.count;
  }

  /** The id of (x, y, z), minted on first sight. */
  id(x: number, y: number, z: number): number {
    const qx = Math.round(x / this.unit) + 0;
    const qy = Math.round(y / this.unit) + 0;
    const qz = Math.round(z / this.unit) + 0;
    let slot = hash3(qx, qy, qz) & this.mask;
    for (;;) {
      const id = this.slots[slot] as number;
      if (id === EMPTY) break;
      const o = id * 3;
      if (this.coords[o] === qx && this.coords[o + 1] === qy && this.coords[o + 2] === qz) return id;
      slot = (slot + 1) & this.mask;
    }
    const id = this.count++;
    if (id * 3 + 3 > this.coords.length) {
      const grown = new Float64Array(this.coords.length * 2);
      grown.set(this.coords);
      this.coords = grown;
    }
    this.coords[id * 3] = qx;
    this.coords[id * 3 + 1] = qy;
    this.coords[id * 3 + 2] = qz;
    this.slots[slot] = id;
    if (this.count * 2 > this.slots.length) this.rehash();
    return id;
  }

  private rehash(): void {
    const capacity = this.slots.length * 2;
    this.slots = new Int32Array(capacity).fill(EMPTY);
    this.mask = capacity - 1;
    for (let id = 0; id < this.count; id++) {
      const o = id * 3;
      let slot = hash3(this.coords[o] as number, this.coords[o + 1] as number, this.coords[o + 2] as number) & this.mask;
      while (this.slots[slot] !== EMPTY) slot = (slot + 1) & this.mask;
      this.slots[slot] = id;
    }
  }
}

/** Mixes the low and high 32-bit words of each rounded coordinate. */
function hash3(x: number, y: number, z: number): number {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ (x | 0), 0x01000193);
  h = Math.imul(h ^ ((x / 4294967296) | 0), 0x01000193);
  h = Math.imul(h ^ (y | 0), 0x01000193);
  h = Math.imul(h ^ ((y / 4294967296) | 0), 0x01000193);
  h = Math.imul(h ^ (z | 0), 0x01000193);
  h = Math.imul(h ^ ((z / 4294967296) | 0), 0x01000193);
  return (h ^ (h >>> 15)) >>> 0;
}
