/** Checks of what acts inside the integration rings of compute_k_from_fe: loads, supports (mapped to mesh node sets) and thermal strain. */

import { minOf } from '@lib/arrayExtrema';
import type { AnalysisCase, FeMeshArtifact } from '@core/model/analysis';
import { item, type Item } from '../fatigue/items';
import type { PlaneModel, RingResult } from './interactionIntegral';

const RADIUS_TOLERANCE = 1e-9;
const MIN_RINGS = 3;

const nodesOf = (mesh: FeMeshArtifact, key: string): readonly number[] =>
  Object.hasOwn(mesh.nodeSets, key) ? (mesh.nodeSets[key] ?? []) : [];

/** Numbers of the rings (of those that feed K: 2..n) whose weight q is > 0 at one of `nodes`. */
function ringsReaching(
  nodes: readonly number[],
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
): number[] {
  const radii = nodes.flatMap((id) => {
    const point = model.coords.get(id);
    return point === undefined ? [] : [Math.hypot(point[0] - tip[0], point[1] - tip[1])];
  });
  return rings.slice(1).flatMap((ring) => (radii.some((r) => r < ring.outerRadius * (1 - RADIUS_TOLERANCE)) ? [ring.ring] : []));
}

function inDomain(what: string, id: string, reached: readonly number[], analysisId: string): Item {
  const first = minOf(reached);
  const advice =
    first - 1 >= MIN_RINGS
      ? `use rings = ${first - 1} (the nearest ring it touches is ${first})`
      : 'enlarge the mesh around the tip or move it away so rings 2..n stay clear of it';
  return item(
    'FRC_LOAD_IN_DOMAIN',
    'warning',
    `${what} '${id}' acts on nodes inside ring(s) ${reached.join(', ')}: its work is not in the domain integral, so K is not valid`,
    advice,
    [analysisId, id],
  );
}

/** Warnings for loads / supports with a node in a ring used for K, and for the load kinds whose nodes cannot be resolved (named, unverified). */
function loadItems(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
  caseName: string,
): Item[] {
  const items: Item[] = [];
  const unresolved: string[] = [];
  for (const id of analysis.loadOrder) {
    const load = analysis.loads[id];
    if (load === undefined || load.loadCase !== caseName) continue;
    const nodes = load.kind === 'gravity' || load.kind === 'inertial' ? [] : nodesOf(mesh, `L_${id}`);
    if (nodes.length === 0) {
      unresolved.push(`${load.kind} '${load.name}'`);
      continue;
    }
    const reached = ringsReaching(nodes, model, tip, rings);
    if (reached.length > 0) items.push(inDomain(`${load.kind} load`, load.name, reached, analysis.id));
  }
  for (const id of analysis.constraintOrder) {
    const reached = ringsReaching(nodesOf(mesh, `C_${id}`), model, tip, rings);
    const constraint = analysis.constraints[id];
    if (constraint !== undefined && reached.length > 0)
      items.push(inDomain(`${constraint.kind} support`, constraint.name, reached, analysis.id));
  }
  if (unresolved.length > 0)
    items.push(
      item(
        'FRC_LOAD_IN_DOMAIN_UNCHECKED',
        'warning',
        `no node set to check against the rings for: ${unresolved.join(', ')} (body forces and face pressures act on the domain itself and are not in the integral)`,
        'keep those loads off the crack-tip region or review the K',
        [analysis.id],
      ),
    );
  return items;
}

/** A temperature load other than a uniform field puts a thermal strain in the domain, and the integral has no thermal term. */
function thermalItems(analysis: AnalysisCase): Item[] {
  const setup = analysis.thermomech;
  if (setup === undefined || setup.field?.kind === 'uniform') return [];
  return [
    item(
      'FRC_THERMAL_IN_DOMAIN',
      'warning',
      'the analysis applies a non-uniform or unspecified temperature field: the thermal strain term of the domain integral is not implemented, so K is not valid',
      'use a uniform temperature, or compute K with a method that includes thermal strain',
      [analysis.id],
    ),
  ];
}

/**
 * Items for what acts in the rings used for K (2..n).
 * @invariant loads of the chosen load case and every support are mapped through the mesh node sets L_<id> / C_<id>; a ring is affected when q > 0 at one of its nodes
 */
export function domainItems(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
  caseName: string,
): Item[] {
  return [...loadItems(analysis, mesh, model, tip, rings, caseName), ...thermalItems(analysis)];
}
