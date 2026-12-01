/** Extent of the model in plant coordinates (plant 11 S3D, S3D-GEN-03 / 04 / 05): the world box of the entities of the objects in scope, metres. */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { entityBounds } from '@core/geometry/bounds';
import { toMetres } from '@core/model/units';
import type { Vec3 } from '@core/model/vectors';
import { getBuilding, orderedElements } from '@aec/building/model';
import { getPiping } from '@aec/plant/piping/model';
import type { CadDocument } from '@core/model/types';
import type { S3dProfile } from '../model';
import { inScope } from './objects';

export interface Extent {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Entity ids of the building elements and routed runs in scope. */
function scopedEntityIds(doc: CadDocument, scope: ReadonlySet<string> | undefined): string[] {
  const piping = getPiping(doc);
  const fromBuilding = orderedElements(getBuilding(doc)).flatMap((element) => (inScope(scope, element.id) ? element.entityIds : []));
  const fromRuns = piping.runOrder.flatMap((id) => (inScope(scope, id, piping.runs[id]?.lineId ?? '') ? (piping.entityIds[id] ?? []) : []));
  return [...fromBuilding, ...fromRuns];
}

/** Per document: the extent of the whole model, and of each scope set (weakly held: a scope built per call is not kept). */
interface ExtentMemo {
  all?: Extent | null;
  readonly scoped: WeakMap<ReadonlySet<string>, Extent | null>;
}

const extents = new WeakMap<CadDocument, ExtentMemo>();

/** Model-frame box in metres of the objects in scope; null when they have no geometry. Memoised per document and scope (GEN-03 / 04 / 05 share it). */
export function modelExtentM(doc: CadDocument, scope?: ReadonlySet<string>): Extent | null {
  const memo = extents.get(doc) ?? { scoped: new WeakMap<ReadonlySet<string>, Extent | null>() };
  extents.set(doc, memo);
  if (scope === undefined) {
    if (memo.all === undefined) memo.all = computeExtentM(doc, undefined);
    return memo.all;
  }
  const known = memo.scoped.get(scope);
  if (known !== undefined) return known;
  const extent = computeExtentM(doc, scope);
  memo.scoped.set(scope, extent);
  return extent;
}

function computeExtentM(doc: CadDocument, scope: ReadonlySet<string> | undefined): Extent | null {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const id of scopedEntityIds(doc, scope)) {
    const entity = doc.entities[id];
    if (entity === undefined) continue;
    const box = entityBounds(entity);
    found = true;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis] as number, box.min[axis] as number);
      max[axis] = Math.max(max[axis] as number, box.max[axis] as number);
    }
  }
  const metres = (v: number[]): Vec3 => [toMetres(doc, v[0] as number), toMetres(doc, v[1] as number), toMetres(doc, v[2] as number)];
  return found ? { min: metres(min), max: metres(max) } : null;
}

/** Axis-aligned box of the box's corners rotated by `rotationDeg` about +Z and moved by `offsetM` (profile origin, mode `site_placement`). */
export function plantExtentM(extent: Extent, origin: S3dProfile['origin']): Extent {
  if (origin.mode === 'none') return extent;
  const angle = (origin.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const x of [extent.min[0], extent.max[0]])
    for (const y of [extent.min[1], extent.max[1]]) {
      xs.push(x * cos - y * sin + origin.offsetM[0]);
      ys.push(x * sin + y * cos + origin.offsetM[1]);
    }
  return { min: [minOf(xs), minOf(ys), extent.min[2] + origin.offsetM[2]], max: [maxOf(xs), maxOf(ys), extent.max[2] + origin.offsetM[2]] };
}
