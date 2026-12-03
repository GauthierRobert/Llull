/**
 * World-space triangles of single solids (no instance resolution: see ./instanceExpansion and ./exportTriangulate `entityToTriangles`).
 * Counter-clockwise from outside (outward normals).
 */

import { type Entity, type Vec3, is2D } from '../model/types';
import { isCurve3D, isSheet } from '../model/curveKinds';
import { applyEulerXYZ, isZeroRotation } from '../lib/eulerRotation';
import { revolutionTriangles } from './revolution';
import { sweepTriangles } from './sweep';
import { loftTriangles } from './loft';
import { subdivisionTriangles } from './subdivision';
import {
  boxFaces,
  extrusionRings,
  meshTriangles,
  coneSurface,
  cylinderRings,
  pyramidFaces,
  ringEdges,
  sideQuads,
  sphereQuads,
  torusQuads,
  wedgeFaces,
} from './tessellation';
import { type Triangle, fanTriangulate, earClipTriangulateVerts } from './triangles';

type Kind<K extends Entity['kind']> = Extract<Entity, { kind: K }>;

function triangulateCylinder(e: Kind<'cylinder'>): Triangle[] {
  const [px, py, pz] = e.position;
  const zb = pz - e.height / 2;
  const zt = pz + e.height / 2;
  const { bottom: bot, top } = cylinderRings(e);
  return [
    ...ringEdges(bot).map(([from, to]): Triangle => [[px, py, zb], to, from]),
    ...ringEdges(top).map(([from, to]): Triangle => [[px, py, zt], from, to]),
    ...sideQuads(bot, top).flatMap(fanTriangulate),
  ];
}

function triangulateCone(e: Kind<'cone'>): Triangle[] {
  const { center, base, sides } = coneSurface(e);
  return [...ringEdges(base).map(([from, to]): Triangle => [center, to, from]), ...sides];
}

function triangulateExtrusion(e: Kind<'extrusion'>): Triangle[] {
  if (e.profile.length < 3) return [];
  const { bottom, top } = extrusionRings(e);
  return [
    // Ear clipping handles non-convex profiles; its triangles face +Z, so the bottom cap is flipped.
    ...earClipTriangulateVerts([...bottom]).map(([a, b, c]): Triangle => [a, c, b]),
    ...earClipTriangulateVerts([...top]),
    ...sideQuads(bottom, top).flatMap(fanTriangulate),
  ];
}

function applyRotationToTriangles(tris: Triangle[], position: Vec3, rotation: Vec3): Triangle[] {
  if (isZeroRotation(rotation)) return tris;
  const rotate = (v: Vec3): Vec3 => applyEulerXYZ(v, position, rotation);
  return tris.map(([a, b, c]): Triangle => [rotate(a), rotate(b), rotate(c)]);
}

/** Triangles of a non-instance entity before its own `rotation` is applied (world position baked in). */
function unrotatedTriangles(e: Entity): Triangle[] {
  if (is2D(e) || isCurve3D(e) || isSheet(e)) return [];
  switch (e.kind) {
    case 'box':
      return boxFaces(e.position, e.size).flatMap(fanTriangulate);
    case 'cylinder':
      return triangulateCylinder(e);
    case 'sphere':
      return sphereQuads(e.position, e.radius).flatMap(fanTriangulate);
    case 'cone':
      return triangulateCone(e);
    case 'torus':
      return torusQuads(e.position, e.ringRadius, e.tubeRadius).flatMap(fanTriangulate);
    case 'wedge':
      return wedgeFaces(e.position, e.size).flatMap(fanTriangulate);
    case 'pyramid':
      return pyramidFaces(e).flatMap(fanTriangulate);
    case 'extrusion':
      return triangulateExtrusion(e);
    case 'mesh':
      return meshTriangles(e.mesh, e.position);
    case 'revolution':
      return revolutionTriangles(e.profile, e.axis, e.angle, e.segments, e.position);
    case 'sweep':
      return sweepTriangles(e, e.position);
    case 'loft':
      return loftTriangles(e, e.position);
    case 'subdivision':
      return subdivisionTriangles(e, e.position);
    case 'instance':
    case 'light':
    case 'camera':
      return [];
  }
}

/** World-space triangles of one entity without resolving instances (instances and 2D shapes return []). */
export function solidTriangles(e: Entity): Triangle[] {
  return applyRotationToTriangles(unrotatedTriangles(e), e.position, e.rotation);
}

const triangleCounts = new WeakMap<Entity, number>();

/**
 * `solidTriangles(e).length` without building rotated triangles: a mesh and a box are counted from their data, any other kind is
 * triangulated unrotated (rotation never changes the count) once per entity object (entities are immutable).
 */
export function solidTriangleCount(e: Entity): number {
  if (e.kind === 'box') return 12;
  if (e.kind === 'mesh') {
    const corners = e.mesh.indices.length > 0 ? e.mesh.indices.length : Math.floor(e.mesh.positions.length / 3);
    return Math.floor(corners / 3);
  }
  let count = triangleCounts.get(e);
  if (count === undefined) {
    count = unrotatedTriangles(e).length;
    triangleCounts.set(e, count);
  }
  return count;
}

/** Triangles of `e` in its own frame (before its rotation and position): decals and texture UVs. */
export function localTriangles(e: Entity): Triangle[] {
  return solidTriangles({ ...e, position: [0, 0, 0], rotation: [0, 0, 0] } as Entity);
}
