/**
 * LIM-1 name migration: a fitted sweep of a document made before the joined layout holds one face per ring edge, and its persistent names
 * (`f<k>`, `e(f<a>|f<b>)`, SC-N1) number those faces. Joining the ring edges of a run into FACE_GROUPS faces renumbers them; this module maps
 * the old numbering onto the new one and rewrites names.
 * @invariant the mapping is read from the two fits themselves (a joined face spans `knotsU.length - 1` consecutive edge faces, in order), never assumed
 * @invariant it assumes the kernel numbers the lateral faces of a sheet solid in the order they are handed over, then the caps (unverified without the
 *   native kernel: a rewritten name that does not resolve is refused by the upgrade's replay with REF_LOST / REF_SPLIT)
 */

import type { SweepEntity } from '../../model/types';
import { fitSweepFaces, fitToleranceOf } from '../sweepEval/fitted';
import { needsFittedFaces } from '../sweepEval/realisation';

/** Old face index -> joined face index for the lateral faces; faces after them (caps) shift down by `lateral - joined`. */
export interface FaceMapping {
  readonly lateralFaces: number;
  readonly joinedFaces: number;
  readonly groupOf: readonly number[];
}

const FACE_TOKEN = /(?<![\w.:-])f(\d+)(?![\w.-])/g;
const EDGE_OF_TWO = /(?<![\w.:-])e\((f\d+)\|(f\d+)\)(#\d+)?/g;

/** The mapping of one sweep, or null when it has no fitted faces, cannot be fitted, or the two layouts do not line up. */
export function sweepFaceMapping(sweep: SweepEntity): FaceMapping | null {
  if (!needsFittedFaces(sweep)) return null;
  const { faceLayout: _layout, ...plain } = sweep;
  const oldFit = fitSweepFaces(plain as SweepEntity, fitToleranceOf(sweep));
  const newFit = fitSweepFaces({ ...plain, faceLayout: 'joined' } as SweepEntity, fitToleranceOf(sweep));
  if ('code' in oldFit || 'code' in newFit) return null;
  const groupOf: number[] = [];
  newFit.surfaces.forEach((surface, joined) => {
    for (let k = 0; k < surface.knotsU.length - 1; k++) groupOf.push(joined);
  });
  return groupOf.length === oldFit.surfaces.length ? { lateralFaces: groupOf.length, joinedFaces: newFit.surfaces.length, groupOf } : null;
}

const isIdentityMapping = (mapping: FaceMapping): boolean => mapping.groupOf.every((joined, old) => joined === old);

const sameMapping = (a: FaceMapping, b: FaceMapping): boolean =>
  a.groupOf.length === b.groupOf.length && a.groupOf.every((g, i) => g === b.groupOf[i]);

/** The one mapping every sweep agrees on (identity mappings ignored), `null` when none changes, `'ambiguous'` when two sweeps number differently. */
export function commonMapping(mappings: readonly FaceMapping[]): FaceMapping | null | 'ambiguous' {
  const changing = mappings.filter((mapping) => !isIdentityMapping(mapping));
  const [first] = changing;
  if (first === undefined) return null;
  return changing.every((mapping) => sameMapping(mapping, first)) ? first : 'ambiguous';
}

function mapIndex(mapping: FaceMapping, index: number): number {
  return index < mapping.lateralFaces ? (mapping.groupOf[index] as number) : index - (mapping.lateralFaces - mapping.joinedFaces);
}

export interface RenamedName {
  readonly text: string;
  /** Edges between two old faces of one joined face: they no longer exist. */
  readonly vanished: readonly string[];
}

/** `text` (a persistent name) with every bare `f<k>` renumbered; `vanished` lists the `e(f<a>|f<b>)` seams that lie inside one joined face. */
export function renameFaceNames(text: string, mapping: FaceMapping): RenamedName {
  const vanished: string[] = [];
  for (const [seam, a, b] of text.matchAll(EDGE_OF_TWO)) {
    if (a === undefined || b === undefined) continue;
    if (mapIndex(mapping, Number(a.slice(1))) === mapIndex(mapping, Number(b.slice(1)))) vanished.push(seam);
  }
  return { text: text.replace(FACE_TOKEN, (_whole, digits: string) => `f${mapIndex(mapping, Number(digits))}`), vanished };
}
