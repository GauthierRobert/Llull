/** Dijkstra on the containment graph (TR-ELC-04): length metric, ties broken by node key then edge id, so the same document always gives the same path. */

import type { ContainmentGraph, GraphEdge } from './containmentGraph';

export interface Reach {
  readonly dist: Map<string, number>;
  /** Edge and previous node each reached node came by; absent for a seed. */
  readonly pred: Map<string, { readonly edge: GraphEdge; readonly from: string }>;
}

type HeapItem = readonly [number, string];
const before = (x: HeapItem, y: HeapItem): boolean => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);

/** Binary min-heap on (distance, node key). */
class MinHeap {
  private readonly items: HeapItem[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: HeapItem): void {
    const items = this.items;
    items.push(item);
    let child = items.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!before(items[child] as HeapItem, items[parent] as HeapItem)) break;
      [items[child], items[parent]] = [items[parent] as HeapItem, items[child] as HeapItem];
      child = parent;
    }
  }
  pop(): HeapItem | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (top === undefined || last === undefined) return top;
    if (items.length === 0) return top;
    items[0] = last;
    let parent = 0;
    for (;;) {
      const [left, right] = [2 * parent + 1, 2 * parent + 2];
      let best = parent;
      if (left < items.length && before(items[left] as HeapItem, items[best] as HeapItem)) best = left;
      if (right < items.length && before(items[right] as HeapItem, items[best] as HeapItem)) best = right;
      if (best === parent) break;
      [items[parent], items[best]] = [items[best] as HeapItem, items[parent] as HeapItem];
      parent = best;
    }
    return top;
  }
}

const TIE_MM = 1e-9;

/** Shortest distances from `seeds` (node key -> start cost) over the edges `accepts` lets through. */
export function shortestPaths(graph: ContainmentGraph, seeds: ReadonlyMap<string, number>, accepts: (edge: GraphEdge) => boolean): Reach {
  const dist = new Map<string, number>(seeds);
  const pred = new Map<string, { edge: GraphEdge; from: string }>();
  const heap = new MinHeap();
  for (const [key, cost] of seeds) heap.push([cost, key]);
  const done = new Set<string>();
  for (let item = heap.pop(); item !== undefined; item = heap.pop()) {
    const [cost, key] = item;
    if (done.has(key) || cost > (dist.get(key) ?? Infinity)) continue;
    done.add(key);
    for (const edge of graph.adjacency.get(key) ?? []) {
      if (!accepts(edge)) continue;
      const other = edge.a === key ? edge.b : edge.a;
      const next = cost + edge.lengthMm;
      const known = dist.get(other);
      if (known === undefined || next < known - TIE_MM) {
        dist.set(other, next);
        pred.set(other, { edge, from: key });
        heap.push([next, other]);
      } else if (Math.abs(next - known) <= TIE_MM && !seeds.has(other)) {
        const current = pred.get(other);
        if (current !== undefined && edge.id < current.edge.id) pred.set(other, { edge, from: key });
      }
    }
  }
  return { dist, pred };
}
