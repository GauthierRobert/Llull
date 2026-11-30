/**
 * Which params of which command hold persistent face / edge names (SC-N1), and which param names the entity they were picked on. Names are read ONLY at these
 * paths: a generic key (`names`, `name`) is also random-variable names, display names, ... Unknown commands are never touched. A plugin command that stores
 * kernel names is added here.
 */

import { mapStringLeaves } from '../history/regenerate';

export interface NameSpec {
  /** Normalized param paths (`[n]` written `[]`) whose strings are the ids of the entities the names were picked on. */
  readonly entity: readonly string[];
  /** Normalized param paths whose strings are persistent names. */
  readonly names: readonly string[];
}

const onId = (names: readonly string[]): NameSpec => ({ entity: ['id'], names });
const FACES = ['faceNames[]', 'faceName'];
const WRAP = onId(['face.faceName', 'faces[].faceName']);

/** @invariant every command listed holds, in a step, names its pick recorded (`recordExtras`) or the caller gave */
const TABLE: Readonly<Record<string, NameSpec>> = {
  fillet_edge: onId(['edgeNames[]', 'corners[].name']),
  chamfer_edge: onId(['edgeNames[]', 'side1Name']),
  fillet_faces: onId(['facesA.names[]', 'facesB.names[]']),
  fillet_full_round: onId(['side1.names[]', 'center.names[]', 'side2.names[]']),
  blend_union: { entity: ['ids[]'], names: ['joints[].name'] },
  draft_faces: onId(FACES),
  move_faces: onId(FACES),
  delete_faces: onId(FACES),
  push_pull_face: onId(FACES),
  split_face: onId(FACES),
  replace_face: onId(FACES),
  create_sketch_plane: { entity: ['face.id'], names: ['face.faceName', 'faceNames[]'] },
  project_edges_to_sketch: onId(['edgeNames[]']),
  set_cfd_boundary: { entity: ['entityId'], names: ['faceRefs[]'] },
  wrap_to_face: WRAP,
  project_to_face: WRAP,
  create_curve_on_face: WRAP,
  emboss_on_face: WRAP,
  unwrap_face: WRAP,
  pattern_on_face: WRAP,
  add_knurl: WRAP,
  split_at_silhouette: WRAP,
  split_face_by_curves: WRAP,
};

export const nameSpecOf = (command: string): NameSpec | undefined => (Object.hasOwn(TABLE, command) ? TABLE[command] : undefined);

const normalized = (path: string): string => path.replace(/\[\d+\]/g, '[]');

/** The strings of `params` at the normalized paths `paths`. */
export function stringsAt(params: unknown, paths: readonly string[]): string[] {
  const found: string[] = [];
  mapStringLeaves(params, (text, path) => {
    if (paths.includes(normalized(path))) found.push(text);
    return text;
  });
  return found;
}

/** `params` with every string at `paths` replaced by `rewrite(text)`. */
export function mapStringsAt(params: unknown, paths: readonly string[], rewrite: (text: string) => string): unknown {
  return mapStringLeaves(params, (text, path) => (paths.includes(normalized(path)) ? rewrite(text) : text));
}
