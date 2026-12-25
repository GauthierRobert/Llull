/**
 * Closed-form volume of one non-instance solid entity, shared by `solidVolume` (commands/inspect) and `resolveMassProperties`.
 * `analytic: false` marks volumes that are themselves a closed-mesh sum (loft, subdivision, non-round sweep): no closed form exists.
 * 'mesh' kind (kernel result or display triangles) and 'instance' are not handled here.
 */

import { type Entity } from '../model/types';
import { signedMeshVolume } from './meshVolume';
import { closedFormMass } from './closedFormMass';
import { crossesAxis } from './revolutionMoments';
import { polygonArea, polygonCentroid } from '../lib/polygon';
import { chainMoments } from './chainMoments';
import { sweepTriangles } from './sweep';
import { sweepAnalyticVolume, sweepConsistencyVolume } from './sweepEval/volume';
import { loftTriangles } from './loft';
import { subdivisionTriangles } from './subdivision';
import { isOpenCage } from './subd/boundary';
import { buildTopology } from './subd/topology';

export interface ClosedFormVolume {
  readonly volume: number;
  readonly analytic: boolean;
  /** Set when the figure is an approximation (curved revolution profile crossing its axis). */
  readonly approximation?: string;
}

/** Volume of a closed, outward-wound triangle soup. */
function closedMeshVolume(positions: number[]): number {
  return Math.abs(signedMeshVolume(positions, []));
}

/** A round section driven by rails that keep it centred and normal to the path: V = circle area x the integral of its rail-driven scale (the premise is `sweepConsistencyVolume`'s); null otherwise. */
function railsVolume(e: Extract<Entity, { kind: 'sweep' }>): number | null {
  return e.section.shape === 'circle' && e.rails !== undefined ? sweepConsistencyVolume(e) : null;
}

/**
 * Round sections: the closed form of sweepAnalyticVolume (annulus area x path length unless laws or orientation change it); a round section driven by
 * rails keeps its circle area and is integrated along the frames (a 24-point ring meshes 1.1 % small); else the tessellated volume.
 */
function sweepVolume(e: Extract<Entity, { kind: 'sweep' }>): ClosedFormVolume {
  const exact = sweepAnalyticVolume(e) ?? railsVolume(e);
  if (exact !== null) return { volume: exact, analytic: true };
  return { volume: closedMeshVolume(sweepTriangles(e).flat(2)), analytic: false };
}

/** Text of a figure whose curved edges cross the revolution axis (relative area error 2.5e-5 of a half circle). */
const CHORD_APPROXIMATION =
  'approximation: the profile has curved edges that cross the revolution axis, integrated on 256 chords per curve (relative error about 3e-5)';

/** The solid of a profile that crosses its axis, or a torus whose tube is wider than its ring: space swept twice counts once (`closedFormMass`). */
function foldedVolume(e: Extract<Entity, { kind: 'revolution' | 'torus' }>): ClosedFormVolume {
  const mass = closedFormMass(e, 1);
  const volume = mass?.properties.volume ?? 0;
  return mass?.exact === false ? { volume, analytic: false, approximation: CHORD_APPROXIMATION } : { volume, analytic: true };
}

/** Pappus: V = sweepAngle x ∬x dA (exact from `curves` when the profile has curved segments, else sweepAngle x |centroid x| x polygon area). */
function revolutionVolume(e: Extract<Entity, { kind: 'revolution' }>): ClosedFormVolume {
  if (crossesAxis(e.profile)) return foldedVolume(e);
  if (e.curves !== undefined && e.curves.some((segment) => segment.type !== 'line')) {
    const { momentX } = chainMoments(e.curves);
    return { volume: (e.angle ?? 2 * Math.PI) * Math.abs(momentX), analytic: true };
  }
  const area = polygonArea(e.profile);
  return { volume: area < 1e-12 ? 0 : (e.angle ?? 2 * Math.PI) * Math.abs(polygonCentroid(e.profile)[0]) * area, analytic: true };
}

/** Area of an extrusion profile: from its exact curves when it has any, else the polygon's. */
function profileArea(e: Extract<Entity, { kind: 'extrusion' }>): number {
  return e.curves?.some((segment) => segment.type !== 'line') === true ? Math.abs(chainMoments(e.curves).area) : polygonArea(e.profile);
}

/** Closed-form (or closed-mesh) volume of a solid; null for 2D shapes, 'mesh' and 'instance'. */
export function closedFormVolume(e: Entity): ClosedFormVolume | null {
  const exact = (volume: number): ClosedFormVolume => ({ volume, analytic: true });
  switch (e.kind) {
    case 'box':
      return exact(e.size[0] * e.size[1] * e.size[2]);
    case 'cylinder':
      return exact(Math.PI * e.radius * e.radius * e.height);
    case 'sphere':
      return exact((4 / 3) * Math.PI * e.radius * e.radius * e.radius);
    case 'extrusion':
      return exact(profileArea(e) * e.depth);
    case 'cone':
      return exact((Math.PI * e.radius * e.radius * e.height) / 3);
    case 'torus':
      if (e.tubeRadius > e.ringRadius) return foldedVolume(e);
      return exact(2 * Math.PI * Math.PI * e.ringRadius * e.tubeRadius * e.tubeRadius);
    case 'wedge':
      return exact((e.size[0] * e.size[1] * e.size[2]) / 2);
    case 'pyramid':
      return exact((e.baseWidth * e.baseDepth * e.height) / 3);
    case 'revolution':
      return revolutionVolume(e);
    case 'sweep':
      return sweepVolume(e);
    case 'loft':
      return { volume: closedMeshVolume(loftTriangles(e).flat(2)), analytic: false };
    case 'subdivision':
      return isOpenCage(buildTopology(e.vertices.length, e.faces))
        ? null
        : { volume: closedMeshVolume(subdivisionTriangles(e).flat(2)), analytic: false };
    default:
      return null;
  }
}
