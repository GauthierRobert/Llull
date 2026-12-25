/**
 * Facet size of an obstructed view-factor run (PHY-03): shadowing is decided per facet pair by ONE segment between centroids, so a coarse mesh can
 * see nothing (or everything) of a partly hidden surface. The matrix is solved at a second facet size and compared.
 */

import type { GeometryQueryEngine } from '@core/geometry/geometryQueries';
import type { Vec3 } from '@core/model/vectors';
import { len3, sub3 } from '@lib/vec3';
import { planarFacets } from './planarFacets';
import type { Facet } from './viewFactorContour';
import { viewFactorExchangeReference } from './viewFactorExchange';

/** Facets (surfaces + blockers) up to which a run is refined or checked at a finer size. */
const REFINE_FACETS = 400;
/** Least number of halvings of the longest surface edge before two agreeing levels are believed. */
const MIN_LEVELS = 3;
/** A factor is resolved when halving the facets moves it by no more than this fraction of it, or by ABSOLUTE_CHANGE. */
const RELATIVE_CHANGE = 0.02;
const ABSOLUTE_CHANGE = 0.002;

export interface ObstructionScene {
  readonly engine: GeometryQueryEngine;
  readonly surfaces: readonly { readonly vertices: readonly Vec3[]; readonly flip: boolean }[];
  readonly blockers: readonly Facet[];
}

/** Largest difference between the matrices of two facet sizes. */
export interface ObstructionCheck {
  /** Facets of the coarser and the finer of the two compared meshes. */
  readonly facets: readonly [number, number];
  readonly from: number;
  readonly to: number;
  /** F[from][to] on the coarser and the finer mesh. */
  readonly factors: readonly [number, number];
  readonly resolved: boolean;
}

export interface Level {
  readonly matrix: readonly (readonly number[])[];
  readonly facets: number;
}

/** The view factors at one facet size, or null above `budget` facets (or for a polygon that cannot be triangulated). */
function solveAt(scene: ObstructionScene, size: number, budget: number): Level | null {
  const groups: (readonly Facet[])[] = [];
  const areas: number[] = [];
  let facets = scene.blockers.length;
  for (const surface of scene.surfaces) {
    const built = planarFacets(surface.vertices, surface.flip, size, budget);
    if (built === undefined || built.overBudget) return null;
    facets += built.facets.length;
    if (facets > budget) return null;
    groups.push(built.facets);
    areas.push(built.area);
  }
  const options = { integration: 'reciprocal' } as const;
  const exchange =
    scene.engine.viewFactorExchange?.(groups, scene.blockers, options) ??
    viewFactorExchangeReference(scene.engine, groups, scene.blockers, options);
  return { matrix: areas.map((area, i) => (exchange[i] ?? []).map((value) => value / area)), facets };
}

function compare(coarse: Level, fine: Level): ObstructionCheck {
  let worst = { excess: Number.NEGATIVE_INFINITY, from: 0, to: 0, factors: [0, 0] as readonly [number, number] };
  coarse.matrix.forEach((row, from) =>
    row.forEach((a, to) => {
      const b = fine.matrix[from]?.[to] ?? 0;
      const excess = Math.abs(a - b) - Math.max(ABSOLUTE_CHANGE, RELATIVE_CHANGE * Math.max(a, b));
      if (excess > worst.excess) worst = { excess, from, to, factors: [a, b] };
    }),
  );
  return { facets: [coarse.facets, fine.facets], from: worst.from, to: worst.to, factors: worst.factors, resolved: worst.excess <= 0 };
}

/** Nothing can stand between two planar polygons when there is no third one. */
export const canObstruct = (scene: ObstructionScene): boolean => scene.surfaces.length > 2 || scene.blockers.length > 0;

/**
 * The facet size (coordinate unit of the scene) reached by halving the longest surface edge until the factors settle or REFINE_FACETS is reached,
 * with the comparison of its last two levels; null when not even two levels fit.
 */
export function settledFacetSize(scene: ObstructionScene, maxFacets: number): { size: number; check: ObstructionCheck } | null {
  const budget = Math.min(REFINE_FACETS, maxFacets);
  let size = 0;
  for (const { vertices } of scene.surfaces)
    vertices.forEach((vertex, k) => {
      size = Math.max(size, len3(sub3(vertices[(k + 1) % vertices.length] ?? vertex, vertex)));
    });
  let previous: Level | null = null;
  let settled: { size: number; check: ObstructionCheck } | null = null;
  for (let level = 1; size > 0; level += 1) {
    size /= 2;
    const solved = solveAt(scene, size, budget);
    if (solved === null) return settled;
    if (previous !== null) {
      settled = { size, check: compare(previous, solved) };
      if (settled.check.resolved && level >= MIN_LEVELS) return settled;
    }
    previous = solved;
  }
  return settled;
}

/**
 * The comparison of a caller-chosen facet size with half of it (or, on a mesh too large for that, with twice it); null when neither can be solved.
 * `solved` = the run at `size` when it already used the reciprocal rule: the same bits, so it is not solved again.
 */
export function checkFacetSize(scene: ObstructionScene, size: number, maxFacets: number, solved: Level | null): ObstructionCheck | null {
  const chosen = solved ?? solveAt(scene, size, maxFacets);
  if (chosen === null) return null;
  const finer = solveAt(scene, size / 2, Math.min(REFINE_FACETS, maxFacets));
  if (finer !== null) return compare(chosen, finer);
  const coarser = solveAt(scene, size * 2, maxFacets);
  return coarser === null ? null : compare(coarser, chosen);
}
