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
import type { ShapeTopology } from '../kernel';
import { hasNames } from './references';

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

const AREA_TOLERANCE = 1e-3;
const MID_TOLERANCE = 1e-4;
const OLD_SEAM = /^e\((f\d+)\|(f\d+)\)(?:#\d+)?$/;
const faceIndexOf = (name: string | undefined): number | null => (name !== undefined && /^f\d+$/.test(name) ? Number(name.slice(1)) : null);
const nearlyEqual = (a: number, b: number): boolean => Math.abs(a - b) <= AREA_TOLERANCE * Math.max(a, b, 1e-12);

/**
 * Geometric check that `mapping` names the same faces and edges on the joined layout as on the old one, from the two exact topologies of one sweep
 * (kernel names `f<k>`): a joined face has the summed area of the old faces it holds, a cap keeps its area and normal sign, an old seam edge between two
 * joined faces is the edge of the mapped pair at the same midpoint. A wrong mapping can still name another EXISTING face, so a rewritten name is checked, not trusted.
 * @returns the mismatches (empty = the mapping holds), or null when a topology carries no persistent names (nothing can be checked)
 */
export function layoutMismatches(before: ShapeTopology, after: ShapeTopology, mapping: FaceMapping): string[] | null {
  if (!hasNames(before, 'face') || !hasNames(before, 'edge') || !hasNames(after, 'face') || !hasNames(after, 'edge')) return null;
  const problems: string[] = [];
  const oldFace = new Map(before.faces.map((face) => [face.name, face]));
  const newFace = new Map(after.faces.map((face) => [face.name, face]));
  const heldArea = Array.from({ length: mapping.joinedFaces }, () => 0);
  for (const [old, joined] of mapping.groupOf.entries())
    heldArea[joined] = (heldArea[joined] ?? 0) + (oldFace.get(`f${old}`)?.area ?? Number.NaN);
  heldArea.forEach((area, joined) => {
    const found = newFace.get(`f${joined}`);
    if (found === undefined || !nearlyEqual(found.area, area))
      problems.push(`f${joined}: area ${found?.area ?? 'missing'} is not the ${area} the old faces held`);
  });
  for (const face of before.faces) {
    const old = faceIndexOf(face.name);
    if (old === null || old < mapping.lateralFaces) continue;
    const found = newFace.get(`f${mapIndex(mapping, old)}`);
    const flipped =
      face.normal !== undefined &&
      found?.normal !== undefined &&
      face.normal[0] * found.normal[0] + face.normal[1] * found.normal[1] + face.normal[2] * found.normal[2] <= 0;
    if (found === undefined || !nearlyEqual(found.area, face.area) || flipped)
      problems.push(`${face.name}: cap not found with the same area and normal as f${mapIndex(mapping, old)}`);
  }
  for (const edge of before.edges) {
    const seam = OLD_SEAM.exec(edge.name ?? '');
    if (seam === null) continue;
    const [first, second] = [
      mapIndex(mapping, Number((seam[1] as string).slice(1))),
      mapIndex(mapping, Number((seam[2] as string).slice(1))),
    ];
    if (first === second) continue;
    const bases = [`e(f${first}|f${second})`, `e(f${second}|f${first})`];
    const scale = 1 + Math.hypot(edge.mid[0], edge.mid[1], edge.mid[2]);
    const there = after.edges.some(
      (candidate) =>
        bases.some((base) => candidate.name === base || candidate.name?.startsWith(`${base}#`) === true) &&
        Math.hypot(candidate.mid[0] - edge.mid[0], candidate.mid[1] - edge.mid[1], candidate.mid[2] - edge.mid[2]) <= MID_TOLERANCE * scale,
    );
    if (!there) problems.push(`${edge.name}: no edge ${bases[0]} at the same midpoint`);
  }
  return problems;
}

/**
 * True when the old topology cannot say WHICH joined face is which: no old cap face exists and some group of joined faces linked by old seams has at most two
 * faces whose held areas are interchangeable (an isolated pair of equal areas, or seamless single faces of equal area). Swapping such faces keeps every
 * area and seam position, so `layoutMismatches` passes and a stored `f<k>` could silently map to the opposite half; the upgrade refuses names on such a sweep.
 */
export function orderUnpinned(before: ShapeTopology, mapping: FaceMapping): boolean {
  if (before.faces.some((face) => (faceIndexOf(face.name) ?? -1) >= mapping.lateralFaces)) return false;
  const oldArea = new Map(before.faces.map((face) => [face.name, face.area]));
  const held = Array.from({ length: mapping.joinedFaces }, () => 0);
  for (const [old, joined] of mapping.groupOf.entries()) held[joined] = (held[joined] ?? 0) + (oldArea.get(`f${old}`) ?? Number.NaN);
  const parent = held.map((_, at) => at);
  const root = (at: number): number => ((parent[at] as number) === at ? at : (parent[at] = root(parent[at] as number)));
  for (const edge of before.edges) {
    const seam = OLD_SEAM.exec(edge.name ?? '');
    if (seam === null) continue;
    const [first, second] = [
      mapIndex(mapping, Number((seam[1] as string).slice(1))),
      mapIndex(mapping, Number((seam[2] as string).slice(1))),
    ];
    if (first !== second && first < held.length && second < held.length) parent[root(first)] = root(second);
  }
  const components = new Map<number, number[]>();
  held.forEach((_, at) => components.set(root(at), [...(components.get(root(at)) ?? []), at]));
  const small = [...components.values()].filter((faces) => faces.length <= 2);
  const area = (at: number): number => held[at] as number;
  return small.some((faces) =>
    faces.length === 2
      ? nearlyEqual(area(faces[0] as number), area(faces[1] as number))
      : small.some((other) => other !== faces && other.length === 1 && nearlyEqual(area(faces[0] as number), area(other[0] as number))),
  );
}
