// Ray index of an instance array's members: a static BVH of each member's bounding-sphere box over the WHOLE array (not a LOD tier, so
// camera motion never invalidates it), cached per transform table + radius (a changed array record is a new table, the old index is
// garbage collected with it). A tier asks for the slots (positions in its ascending `members` list) whose sphere the ray touches:
// the BVH candidates, minus the members the tier does not draw (omitted / other tier / culled), under the same sphere test as the linear scan.
// Small arrays use the linear scan. Up to `SYNC_MAX_MEMBERS` the BVH is built on the first ray (about 0.1 s per 100k); above, in a Web Worker
// (else a deferred task) while picks answer nothing and the status line says so.

import { buildInstanceBvh, importInstanceBvh, type InstanceBvh } from '@core/geometry/instanceBvh';
import { INSTANCE_STRIDE } from '@core/model/instanceArray';
import { useStore } from '@ui/store';
import type { BvhBuildAnswer, BvhBuildRequest } from '../plant/plantBvhProtocol';

/** Below this many members of an array a linear scan beats an index. */
export const PICK_INDEX_MIN_MEMBERS = 2048;
/** Up to this many members the index is built on the calling thread, on the first pointer ray. */
export const SYNC_MAX_MEMBERS = 150_000;

export interface PickRay {
  readonly origin: readonly [number, number, number];
  readonly direction: readonly [number, number, number];
}

function touchesSphere(table: Float64Array, index: number, ray: PickRay, radius: number): boolean {
  const at = index * INSTANCE_STRIDE;
  const [ox, oy, oz] = ray.origin;
  const [ux, uy, uz] = ray.direction;
  const dx = (table[at] ?? 0) - ox;
  const dy = (table[at + 1] ?? 0) - oy;
  const dz = (table[at + 2] ?? 0) - oz;
  const t = (dx * ux + dy * uy + dz * uz) / (ux * ux + uy * uy + uz * uz);
  const px = dx - ux * t;
  const py = dy - uy * t;
  const pz = dz - uz * t;
  return px * px + py * py + pz * pz <= radius * radius;
}

/** Slots (positions in `members`) whose sphere of `radius` about the member origin the ray touches, ascending (linear scan). */
export function bruteSphereSlots(table: Float64Array, members: Uint32Array, radius: number, ray: PickRay): number[] {
  const slots: number[] = [];
  members.forEach((index, slot) => {
    if (touchesSphere(table, index, ray, radius)) slots.push(slot);
  });
  return slots;
}

/** BVH over the sphere boxes of the first `count` members of `table` (box `i` = member `i`). */
export function buildSphereIndex(table: Float64Array, count: number, radius: number): InstanceBvh {
  const boxes = new Float64Array(count * 6);
  for (let index = 0; index < count; index++) {
    const at = index * INSTANCE_STRIDE;
    for (let axis = 0; axis < 3; axis++) {
      const centre = table[at + axis] ?? 0;
      boxes[index * 6 + axis] = centre - radius;
      boxes[index * 6 + 3 + axis] = centre + radius;
    }
  }
  return buildInstanceBvh(boxes);
}

/** Position of `value` in the ascending `list`, or -1. */
function slotOf(list: Uint32Array, value: number): number {
  let [low, high] = [0, list.length - 1];
  while (low <= high) {
    const mid = (low + high) >> 1;
    const at = list[mid] ?? 0;
    if (at === value) return mid;
    if (at < value) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

/** Same slots as `bruteSphereSlots`, through the array-wide index (`members` ascending). */
export function indexedSphereSlots(bvh: InstanceBvh, table: Float64Array, members: Uint32Array, radius: number, ray: PickRay): number[] {
  const slots: number[] = [];
  for (const index of bvh.rayQuery([...ray.origin], [...ray.direction])) {
    const slot = slotOf(members, index);
    if (slot >= 0 && touchesSphere(table, index, ray, radius)) slots.push(slot);
  }
  return slots;
}

interface Entry {
  bvh: InstanceBvh | undefined;
  building: boolean;
}

const entries = new WeakMap<Float64Array, Map<number, Entry>>();

function say(message: string): void {
  useStore.getState().setStatusMessage(message);
}

function buildInWorker(table: Float64Array, count: number, radius: number, done: (bvh: InstanceBvh | undefined) => void): boolean {
  if (typeof Worker === 'undefined') return false;
  try {
    const worker = new Worker(new URL('../plant/plantBvh.worker.ts', import.meta.url), { type: 'module' });
    const finish = (bvh: InstanceBvh | undefined): void => {
      worker.terminate();
      done(bvh);
    };
    worker.onmessage = (event: MessageEvent<BvhBuildAnswer>): void => finish(importInstanceBvh(event.data.buffers));
    worker.onerror = (): void => finish(undefined);
    const boxes = new Float64Array(count * 6);
    for (let index = 0; index < count; index++)
      for (let axis = 0; axis < 3; axis++) {
        const centre = table[index * INSTANCE_STRIDE + axis] ?? 0;
        boxes[index * 6 + axis] = centre - radius;
        boxes[index * 6 + 3 + axis] = centre + radius;
      }
    const request: BvhBuildRequest = { key: 0, boxes };
    worker.postMessage(request, [boxes.buffer]);
    return true;
  } catch {
    return false;
  }
}

function startAsyncBuild(table: Float64Array, count: number, radius: number, entry: Entry): void {
  entry.building = true;
  say(`Indexing ${count.toLocaleString('en-US')} instance members for hover and pick; whole-array selection until ready`);
  const finish = (bvh: InstanceBvh | undefined): void => {
    entry.bvh = bvh ?? buildSphereIndex(table, count, radius);
    entry.building = false;
    say('Instance member hover and pick ready');
  };
  if (!buildInWorker(table, count, radius, finish)) setTimeout(() => finish(undefined), 50);
}

/**
 * Slots finder of one tier of one array. `table` / `arrayCount` describe the whole array (the cache key), `members` the ascending member
 * indices the tier draws. While a large array is still being indexed the finder answers no slot (the viewport falls back to selecting the whole array).
 */
export function createSlotFinder(
  table: Float64Array,
  arrayCount: number,
  members: Uint32Array,
  radius: number,
): (ray: PickRay) => number[] {
  if (arrayCount < PICK_INDEX_MIN_MEMBERS) return (ray) => bruteSphereSlots(table, members, radius, ray);
  return (ray) => {
    const perRadius = entries.get(table) ?? new Map<number, Entry>();
    entries.set(table, perRadius);
    const entry = perRadius.get(radius) ?? { bvh: undefined, building: false };
    perRadius.set(radius, entry);
    if (entry.bvh === undefined) {
      if (arrayCount <= SYNC_MAX_MEMBERS) entry.bvh = buildSphereIndex(table, arrayCount, radius);
      else {
        if (!entry.building) startAsyncBuild(table, arrayCount, radius, entry);
        return [];
      }
    }
    return indexedSphereSlots(entry.bvh, table, members, radius, ray);
  };
}
