/** Where `check_am_overhang` reads its surface from: the exact planar faces of a kernel shape, else the tessellated facets (PHY-16 §5.4). */

import { entityToTriangles } from '@core/geometry/entityTriangles';
import type { GeometryKernel } from '@core/geometry/kernel';
import { recipeOf } from '@core/geometry/shapeRecipe';
import type { CadDocument, Entity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { normalize3 } from '@lib/vec3';
import { downskinAngleDeg, triangleSamples, type AngleSample } from './overhang';

/** A group of surface samples that is reported as one row: a B-rep face (exact) or the facets sharing one normal (mesh). */
export interface SurfaceGroup {
  readonly id: string;
  readonly surface: string;
  /** The face normal (exact planar face) or the shared facet normal; document axes, unit. */
  readonly normal: Vec3;
  readonly samples: readonly AngleSample[];
}

export interface SurfaceSource {
  readonly method: 'exact' | 'mesh';
  readonly groups: readonly SurfaceGroup[];
  /** Why the exact path was not used (mesh method only; null when no kernel was asked for). */
  readonly fallback: string | null;
}

/** Facets whose unit normals agree to 1e-6 share one row of the mesh path: a tilted planar face is one row, a curved one many. */
const normalKey = (normal: Vec3): string => normal.map((component) => (Math.round(component * 1e6) + 0).toString()).join(',');

function exactGroups(entity: Entity, kernel: GeometryKernel, build: Vec3): { groups: SurfaceGroup[] } | { reason: string } {
  if (entity.kind === 'instance') return { reason: 'an instance has no exact shape of its own' };
  const shape = kernel.evaluate(recipeOf(entity));
  const topology = shape === null ? null : kernel.topology(shape);
  if (topology === null) return { reason: 'the kernel has no exact topology for this solid' };
  const curved = topology.faces.filter((face) => face.surface !== 'plane' || face.normal === undefined);
  if (curved.length > 0)
    return {
      reason: `${curved.length} of ${topology.faces.length} faces are not planar (their exact normal varies): using the tessellated facets`,
    };
  return {
    groups: topology.faces.map((face) => ({
      id: face.name ?? `face:${face.index}`,
      surface: face.surface,
      normal: normalize3(face.normal ?? [0, 0, 1]),
      samples: [{ area: face.area, angleDeg: downskinAngleDeg(normalize3(face.normal ?? [0, 0, 1]), build) }],
    })),
  };
}

/**
 * The surface of `entity` as groups of angle samples.
 * @invariant display-mesh: planar facets are exact; a curved face is only as accurate as the display tessellation (a sphere reads its area within 3 %), and `source` exact needs no mesh
 * @invariant kernel-optional: with a kernel whose shape for the solid has only planar faces the groups are its exact faces (named by the kernel, else `face:<index>`; method
 *   exact); in every other case (no kernel, a curved face, an instance, `forceMesh`) the world triangles of the entity grouped by facet normal (`normal:<n>`; method mesh)
 */
export function surfaceSource(
  doc: CadDocument,
  entity: Entity,
  build: Vec3,
  kernel: GeometryKernel | null | undefined,
  forceMesh: boolean,
): SurfaceSource {
  let fallback: string | null = null;
  if (!forceMesh && kernel !== null && kernel !== undefined) {
    const exact = exactGroups(entity, kernel, build);
    if ('groups' in exact) return { method: 'exact', groups: exact.groups, fallback: null };
    fallback = exact.reason;
  }
  const byNormal = new Map<string, { normal: Vec3; samples: AngleSample[] }>();
  for (const { sample, normal } of triangleSamples(entityToTriangles(entity, doc), build)) {
    const key = normalKey(normal);
    const bucket = byNormal.get(key);
    if (bucket === undefined) byNormal.set(key, { normal, samples: [sample] });
    else bucket.samples.push(sample);
  }
  return {
    method: 'mesh',
    fallback,
    groups: [...byNormal.values()].map(({ normal, samples }, index) => ({ id: `normal:${index + 1}`, surface: 'facets', normal, samples })),
  };
}
