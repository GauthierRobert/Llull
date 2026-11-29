// Per-face colours of parametric primitives (`set_face_color`, LIM-1). Such a primitive is drawn on its own from the core tessellation
// (`faceColorMesh`, the triangles the colours refer to), never through a shared prototype: colours are not part of a prototype key.

import type * as THREE from 'three';
import type { Entity, FaceColor } from '@core/model/types';
import { faceColorMesh, faceColorsOf } from '@core/geometry/faceColors';
import { buildFaceColoredGeometry } from './meshSolidGeometry';

/** The face colours of a parametric primitive (mesh solids keep their own branch), undefined when it has none. */
export function primitiveFaceColors(entity: Entity): readonly FaceColor[] | undefined {
  return entity.kind === 'mesh' ? undefined : faceColorsOf(entity);
}

/** True when `entity` is a primitive that must be drawn individually with per-face colours. */
export const hasPrimitiveFaceColors = (entity: Entity): boolean => primitiveFaceColors(entity) !== undefined;

/** Unwelded geometry of the primitive's tessellation, a `color` attribute per corner (faces from their signature, the rest `baseColor`). */
export function buildPrimitiveFaceColoredGeometry(
  entity: Entity,
  faceColors: readonly FaceColor[],
  baseColor: string,
): THREE.BufferGeometry {
  return buildFaceColoredGeometry(faceColorMesh(entity), faceColors, baseColor);
}
