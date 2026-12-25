/**
 * Persistent faces of FE targets (SC-N1 names): a target is given as points near faces; an exact kernel also names each face after where it came from.
 * The names are recorded with the target, so that after the part is resized, moved or its history replayed the points are put back on the same faces.
 */

import type { GeometryKernel, ShapeHandle, ShapeTopology } from '@core/geometry/kernel';
import { hasNames, namesOf, resolveNames } from '@core/geometry/naming/references';
import { operandRecipe } from '@core/geometry/operandRecipe';
import { entityBoundsInDoc, boundsExtent } from '@core/geometry/bounds';
import { is3D, type CadDocument } from '@core/model/types';
import type { FeaTarget } from '@core/model/feaTarget';
import type { Vec3 } from '@core/model/vectors';
import { z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { distance3 } from '@lib/vec3';

/** Shared by every command that takes a `target`. */
export const faceNamesSchema = z
  .array(z.string().min(1))
  .optional()
  .describe(
    'Persistent names of the faces of target.facesNear, one per point (recorded automatically; see inspect_topology). With them the target follows its ' +
      'faces when the part is resized or moved.',
  );

export interface FaceBinding {
  readonly target: FeaTarget;
  /** Names to record with the step (null: given by the caller, or the kernel has none). */
  readonly record: readonly string[] | null;
  /** Leading space; '' when every face was found. */
  readonly note: string;
}

interface NamedPart {
  readonly kernel: GeometryKernel;
  readonly shape: ShapeHandle;
  readonly topology: ShapeTopology;
  /** Largest distance at which a point is on a face. */
  readonly tolerance: number;
}

/** The part on a kernel that names faces and answers face queries; null = points only (mesh kernel, imported mesh). */
function namedPart(doc: CadDocument, entityId: string, kernel: GeometryKernel | null): NamedPart | null {
  const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
  if (kernel?.faceQuery === undefined || entity === undefined || !is3D(entity)) return null;
  const shape = kernel.evaluate(operandRecipe(kernel, entity));
  if (shape === null) return null;
  const topology = kernel.topology(shape);
  if (!hasNames(topology, 'face')) return null;
  return { kernel, shape, topology, tolerance: 1e-3 * boundsExtent(entityBoundsInDoc(doc, entity)) + 1e-6 };
}

/** The face each point lies on; null when one of them is off the part or on an edge. */
function facesUnder(part: NamedPart, points: readonly Vec3[]): number[] | null {
  const hits = part.kernel.faceQuery?.distance(part.shape, points) ?? null;
  if (hits === null || hits.some((hit) => hit.face < 0 || hit.distance > part.tolerance)) return null;
  return hits.map((hit) => hit.face);
}

/** `point` when it lies inside `face`, else the interior point of the face nearest to it. */
function pointOnFace(part: NamedPart, face: number, point: Vec3): Vec3 {
  const query = part.kernel.faceQuery;
  if (query?.faceContains(part.shape, face, point, part.tolerance * 1e-3) === true) return point;
  const detail = query?.faceDetails(part.shape)?.find(({ index }) => index === face);
  const [first, ...rest] = detail?.samples ?? [];
  if (first === undefined) return detail?.centroid ?? point;
  return rest.reduce((best, sample) => (distance3(sample, point) < distance3(best, point) ? sample : best), first);
}

interface Placed {
  readonly points: readonly Vec3[];
  readonly lost: number;
  readonly split: number;
}

/** Each point on the face its name says; a lost face keeps its point, a split one takes the piece nearest to the point. */
function placeOnNames(part: NamedPart, points: readonly Vec3[], names: readonly string[]): Placed {
  let lost = 0;
  let split = 0;
  const placed = points.map((point, index) => {
    const name = names[index];
    if (name === undefined) return point;
    const found = resolveNames(part.topology, 'face', [name]);
    if (found.ok) return found.indices[0] === undefined ? point : pointOnFace(part, found.indices[0], point);
    if (found.split.length === 0) {
      lost += 1;
      return point;
    }
    split += 1;
    const pieces = part.topology.faces.filter((face) => face.name === name || face.name?.startsWith(`${name}#`) === true);
    const candidates = pieces.map((face) => pointOnFace(part, face.index, point));
    return candidates.reduce((best, at) => (distance3(at, point) < distance3(best, point) ? at : best), candidates[0] ?? point);
  });
  return { points: placed, lost, split };
}

const noteOf = ({ lost, split }: Placed, entityId: string): string =>
  (lost > 0 ? ` WARNING: ${lost} face(s) of the target are no longer on '${entityId}': pick them again.` : '') +
  (split > 0 ? ` WARNING: ${split} face(s) of the target on '${entityId}' are now several faces; the nearest piece was kept.` : '');

const samePoints = (a: readonly Vec3[], b: readonly Vec3[]): boolean => a.every((point, index) => point === b[index]);

/**
 * `target` bound to its faces: with `names` (a replayed step) the points move onto the faces of those names; without, the names of the faces under the points are
 * looked up. A kernel without names, edge / point targets and points off the part leave the target as given.
 */
export function bindFaces(
  doc: CadDocument,
  target: FeaTarget,
  names: readonly string[] | undefined,
  kernel: GeometryKernel | null,
): FaceBinding {
  const points = target.facesNear ?? [];
  const { faceNames: _stale, ...plain } = target;
  if (points.length === 0) return { target: plain, record: null, note: '' };
  const given = names !== undefined && names.length === points.length ? names : undefined;
  const part = namedPart(doc, target.entityId, kernel);
  const ignored =
    names === undefined || given !== undefined
      ? ''
      : ` WARNING: faceNames ignored: ${names.length} name(s) for ${points.length} point(s) of facesNear.`;
  if (part === null) return { target: given === undefined ? plain : { ...plain, faceNames: given }, record: null, note: ignored };
  if (given !== undefined) {
    const placed = placeOnNames(part, points, given);
    return { target: { ...plain, facesNear: placed.points, faceNames: given }, record: null, note: noteOf(placed, target.entityId) };
  }
  const faces = facesUnder(part, points);
  const found = faces === null ? null : namesOf(part.topology, 'face', faces);
  return found === null
    ? { target: plain, record: null, note: ignored }
    : { target: { ...plain, faceNames: found }, record: found, note: ignored };
}

/** `result` recording the face names found for `binding` with the step, so a replay finds the faces by name. */
export const recordingFaces = (binding: FaceBinding | null, result: CommandResult): CommandResult =>
  binding === null || binding.record === null ? result : { ...result, recordExtras: { faceNames: binding.record } };

/** Faces a target names that are no longer on its part (0 without names or without an exact kernel). */
export function lostFaceCount(doc: CadDocument, target: FeaTarget, kernel: GeometryKernel | null): number {
  const { faceNames } = target;
  const part = faceNames === undefined ? null : namedPart(doc, target.entityId, kernel);
  if (part === null || faceNames === undefined) return 0;
  return faceNames.filter((name) => {
    const found = resolveNames(part.topology, 'face', [name]);
    return !found.ok && found.split.length === 0;
  }).length;
}

/** A bound target after its part changed: the same object when every point is still on its face. */
export function followFaces(doc: CadDocument, target: FeaTarget, kernel: GeometryKernel | null): { target: FeaTarget; note: string } {
  if (target.faceNames === undefined || target.facesNear === undefined) return { target, note: '' };
  const bound = bindFaces(doc, target, target.faceNames, kernel);
  const moved = !samePoints(bound.target.facesNear ?? [], target.facesNear);
  return { target: moved ? bound.target : target, note: bound.note };
}
