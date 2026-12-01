/**
 * Rebuild aids of a mesh result (UNSTRUCTURED_SPEC D10): the nodal density sliced on a section plane and resampled on a regular grid (the
 * contour / width pipeline of the voxel path reads that grid), and the volume-weighted comparison of a rebuilt solid with the optimum.
 */

import type { SymmetryPlane, TopologyStudy } from '@core/model/topology';
import type { CadDocument, Vec3 } from '@core/model/types';
import { cross3, dot3, sub3 } from '@lib/vec3';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { padNodeGrid } from './contours';
import type { MeshDomain } from './meshDomain';
import { get, pointAt } from './meshMath';
import { nodalDensity } from './meshIso';
import { meshRegionMasks } from './meshRegions';
import type { Comparison, Section } from './rebuild';

const NORMAL_AXIS: Readonly<Record<SymmetryPlane, Axis>> = { XY: 2, XZ: 1, YZ: 0 };
const PLANE_AXES: Readonly<Record<SymmetryPlane, readonly [Axis, Axis]>> = { XY: [0, 1], XZ: [0, 2], YZ: [1, 2] };
/** Most grid points of a section (the spacing grows to stay under it). */
const SECTION_POINT_CAP = 4_000_000;
/** Barycentric slack: a point on a shared face belongs to both tetrahedra. */
const INSIDE = -1e-9;

type Axis = 0 | 1 | 2;

/** Signed volume of the tetrahedron (a, b, c, d). */
const volumeOf = (a: Vec3, b: Vec3, c: Vec3, d: Vec3): number => dot3(sub3(b, a), cross3(sub3(c, a), sub3(d, a))) / 6;

interface Tet {
  readonly nodes: readonly number[];
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
}

/** The design-domain tetrahedra with their corners in document units. */
function designTets(domain: MeshDomain, lengthFactor: number): Tet[] {
  const per = domain.nodesPerElement;
  const tets: Tet[] = [];
  for (let element = 0; element < domain.count; element += 1) {
    if (domain.inDesign[element] !== 1) continue;
    const nodes = [0, 1, 2, 3].map((k) => get(domain.elements, per * element + k));
    const corners = nodes.map((node) => pointAt(domain.nodes, node).map((x) => x / lengthFactor) as unknown as Vec3) as [
      Vec3,
      Vec3,
      Vec3,
      Vec3,
    ];
    tets.push({ nodes, corners });
  }
  return tets;
}

/**
 * The nodal density of a mesh result on a plane: a regular grid of `spacing` (document units) over the design domain, each point interpolated linearly
 * in the tetrahedron that holds it (0 outside the design domain).
 * @failure a plane that misses the design domain -> a message
 */
export function meshSectionOf(
  domain: MeshDomain,
  field: Float32Array,
  options: {
    readonly plane: SymmetryPlane | undefined;
    readonly offset: number | undefined;
    readonly spacing: number;
    readonly lengthFactor: number;
  },
): Section | string {
  const plane = options.plane ?? 'XY';
  const [u, v] = PLANE_AXES[plane];
  const normal = NORMAL_AXIS[plane];
  const density = nodalDensity(domain, field);
  const tets = designTets(domain, options.lengthFactor);
  const lowOf = (axis: Axis): number => minOf(tets.flatMap((tet) => tet.corners.map((corner) => corner[axis])));
  const highOf = (axis: Axis): number => maxOf(tets.flatMap((tet) => tet.corners.map((corner) => corner[axis])));
  const [lowU, lowV, lowN] = [lowOf(u), lowOf(v), lowOf(normal)];
  const level = options.offset ?? (lowN + highOf(normal)) / 2;
  if (!(lowN <= level && level <= highOf(normal))) return `the plane ${plane} at ${level} misses the design domain`;
  const spacing = Math.max(options.spacing, Math.sqrt(((highOf(u) - lowU) * (highOf(v) - lowV)) / SECTION_POINT_CAP));
  const cols = Math.max(2, Math.ceil((highOf(u) - lowU) / spacing) + 1);
  const rows = Math.max(2, Math.ceil((highOf(v) - lowV) / spacing) + 1);
  const values = new Float64Array(cols * rows);
  const seen = new Uint8Array(cols * rows);
  for (const tet of tets) {
    const along = tet.corners.map((corner) => corner[normal]);
    if (minOf(along) > level || maxOf(along) < level) continue;
    const [p0, p1, p2, p3] = tet.corners;
    const total = volumeOf(p0, p1, p2, p3);
    if (!(Math.abs(total) > 1e-300)) continue;
    const range = (axis: Axis, low: number, count: number): [number, number] => {
      const coordinates = tet.corners.map((corner) => corner[axis]);
      return [
        Math.max(0, Math.ceil((minOf(coordinates) - low) / spacing - 1e-9)),
        Math.min(count - 1, Math.floor((maxOf(coordinates) - low) / spacing + 1e-9)),
      ];
    };
    const [i0, i1] = range(u, lowU, cols);
    const [j0, j1] = range(v, lowV, rows);
    for (let j = j0; j <= j1; j += 1)
      for (let i = i0; i <= i1; i += 1) {
        if (seen[i + cols * j] === 1) continue;
        const point: [number, number, number] = [0, 0, 0];
        point[u] = lowU + i * spacing;
        point[v] = lowV + j * spacing;
        point[normal] = level;
        const weights = [
          volumeOf(point, p1, p2, p3),
          volumeOf(p0, point, p2, p3),
          volumeOf(p0, p1, point, p3),
          volumeOf(p0, p1, p2, point),
        ].map((w) => w / total);
        if (weights.some((w) => w < INSIDE)) continue;
        values[i + cols * j] = weights.reduce((sum, w, k) => sum + w * get(density, get(tet.nodes, k)), 0);
        seen[i + cols * j] = 1;
      }
  }
  return {
    plane,
    axes: [u, v],
    level,
    nodes: padNodeGrid({ cols, rows, values }),
    origin: [lowU, lowV],
    voxel: spacing,
    domainArea: seen.reduce((sum, flag) => sum + flag, 0) * spacing * spacing,
  };
}

/**
 * Volume-weighted comparison of the solid `entityId` with the thresholded mesh field: an element counts for the rebuild when its centroid lies inside
 * the solid; IoU = volume(rebuild and optimum) / volume(rebuild or optimum) over the design-domain elements.
 * @failure unknown / non-solid entity -> a message
 */
export function compareMeshRebuild(
  doc: CadDocument,
  study: TopologyStudy,
  domain: MeshDomain,
  field: Float32Array,
  entityId: string,
  lengthFactor: number,
): Comparison | string {
  const masks = meshRegionMasks(doc, domain, lengthFactor, [{ kind: 'entity', entityId }]);
  if ('error' in masks) return masks.error;
  let both = 0;
  let either = 0;
  let rebuild = 0;
  let optimum = 0;
  let rebuildElements = 0;
  let optimumElements = 0;
  for (let element = 0; element < domain.count; element += 1) {
    if (domain.inDesign[element] !== 1) continue;
    const volume = get(domain.volumes, element);
    const a = masks.mask[element] === 1;
    const b = get(field, element) >= study.settings.threshold.value;
    if (a) {
      rebuild += volume;
      rebuildElements += 1;
    }
    if (b) {
      optimum += volume;
      optimumElements += 1;
    }
    if (a && b) both += volume;
    if (a || b) either += volume;
  }
  return {
    iou: either === 0 ? 0 : both / either,
    volumeRatio: optimum === 0 ? null : rebuild / optimum,
    rebuildVoxels: rebuildElements,
    optimumVoxels: optimumElements,
  };
}
