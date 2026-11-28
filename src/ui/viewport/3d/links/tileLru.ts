// Pure LRU of resident tiles by GPU bytes (RV1 RV-M5). `evict` returns the entries to dispose, least recently used first, never one in `keep`.

export const DEFAULT_TILE_BUDGET_BYTES = 256 * 1024 * 1024;

interface Entry<T> {
  readonly value: T;
  readonly bytes: number;
  used: number;
}

export class TileLru<T> {
  private readonly entries = new Map<number, Entry<T>>();
  private clock = 0;
  private total = 0;

  constructor(readonly budgetBytes: number = DEFAULT_TILE_BUDGET_BYTES) {}

  get bytes(): number {
    return this.total;
  }

  get size(): number {
    return this.entries.size;
  }

  has(id: number): boolean {
    return this.entries.has(id);
  }

  get(id: number): T | undefined {
    return this.entries.get(id)?.value;
  }

  values(): T[] {
    return [...this.entries.values()].map((entry) => entry.value);
  }

  /** Marks `id` used now. */
  touch(id: number): void {
    const entry = this.entries.get(id);
    if (entry !== undefined) entry.used = ++this.clock;
  }

  add(id: number, value: T, bytes: number): void {
    const previous = this.entries.get(id);
    if (previous !== undefined) this.total -= previous.bytes;
    this.entries.set(id, { value, bytes, used: ++this.clock });
    this.total += bytes;
  }

  /** Removes least-recently-used entries outside `keep` until the total is within budget; returns what was removed. */
  evict(keep: ReadonlySet<number>): { id: number; value: T }[] {
    if (this.total <= this.budgetBytes) return [];
    const candidates = [...this.entries.entries()].filter(([id]) => !keep.has(id)).sort((a, b) => a[1].used - b[1].used);
    const removed: { id: number; value: T }[] = [];
    for (const [id, entry] of candidates) {
      if (this.total <= this.budgetBytes) break;
      this.entries.delete(id);
      this.total -= entry.bytes;
      removed.push({ id, value: entry.value });
    }
    return removed;
  }

  /** Empties the cache and returns every value (to dispose). */
  clear(): T[] {
    const values = [...this.entries.values()].map((entry) => entry.value);
    this.entries.clear();
    this.total = 0;
    return values;
  }
}
