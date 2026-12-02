/** Currency of a drawing: whether its content hash still matches the document, which objects changed, and the revision clouds around them. */

import type { CadDocument } from '@core/model/types';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { sourceName } from '../generate';
import type { Cloud, DrawingRecord, ObjectStamp } from '../model';
import { isMissing, collectDrawing, type DrawingCatalog, type DrawingRead, type Missing } from '../read';

export type DrawingState =
  | { readonly state: 'current'; readonly read: DrawingRead }
  | { readonly state: 'out_of_date'; readonly read: DrawingRead; readonly changed: readonly string[] }
  | { readonly state: 'source_missing'; readonly missing: Missing };

const same = (a: ObjectStamp | undefined, b: ObjectStamp | undefined): boolean => a?.hash === b?.hash;

/** Ids of the objects added, removed or changed between two stamp sets, sorted. */
export function changedObjects(before: Readonly<Record<string, ObjectStamp>>, after: Readonly<Record<string, ObjectStamp>>): string[] {
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...ids]
    .filter((id) => !same(Object.hasOwn(before, id) ? before[id] : undefined, Object.hasOwn(after, id) ? after[id] : undefined))
    .sort();
}

/** The state of `record`: reads it once and compares the content hash only. */
export function stateOf(doc: CadDocument, record: DrawingRecord, catalog: DrawingCatalog): DrawingState {
  const read = collectDrawing(doc, record, catalog);
  if (isMissing(read)) return { state: 'source_missing', missing: read };
  if (read.contentHash === record.contentHash) return { state: 'current', read };
  return { state: 'out_of_date', read, changed: changedObjects(record.objects, read.stamps) };
}

/** Name of the source, for result rows. */
export const sourceOf = (doc: CadDocument, record: DrawingRecord): string => sourceName(doc, record);

const MARGIN_MM = 200;

interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

const overlapXY = (a: Box, b: Box): boolean => a.min[0] <= b.max[0] && b.min[0] <= a.max[0] && a.min[1] <= b.max[1] && b.min[1] <= a.max[1];

/** Revision clouds: the old and new bounds of each changed object grown by 200 mm, overlapping ones (in plan) merged into one cloud. */
export function cloudsFor(
  before: Readonly<Record<string, ObjectStamp>>,
  after: Readonly<Record<string, ObjectStamp>>,
  changed: readonly string[],
): Cloud[] {
  let boxes: Box[] = changed.flatMap((id) => {
    const stamps = [Object.hasOwn(before, id) ? before[id] : undefined, Object.hasOwn(after, id) ? after[id] : undefined].flatMap(
      (stamp) => stamp ?? [],
    );
    if (stamps.length === 0) return [];
    return [
      {
        min: [0, 1, 2].map((axis) => minOf(stamps.map((stamp) => stamp.min[axis] as number)) - MARGIN_MM) as [number, number, number],
        max: [0, 1, 2].map((axis) => maxOf(stamps.map((stamp) => stamp.max[axis] as number)) + MARGIN_MM) as [number, number, number],
      },
    ];
  });
  for (let merged = true; merged; ) {
    merged = false;
    const next: Box[] = [];
    for (const box of boxes) {
      const hit = next.find((candidate) => overlapXY(candidate, box));
      if (hit === undefined) next.push({ min: [...box.min], max: [...box.max] });
      else {
        for (const axis of [0, 1, 2] as const) {
          hit.min[axis] = Math.min(hit.min[axis], box.min[axis]);
          hit.max[axis] = Math.max(hit.max[axis], box.max[axis]);
        }
        merged = true;
      }
    }
    boxes = next;
  }
  return boxes.map((box) => ({
    min: box.min.map((value) => Math.round(value * 1000) / 1000) as [number, number, number],
    max: box.max.map((value) => Math.round(value * 1000) / 1000) as [number, number, number],
  }));
}
