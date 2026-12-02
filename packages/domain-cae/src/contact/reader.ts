/**
 * Contact results of a nonlinear_static solve (PHY-06 TR-CNT-10, FR-CNT-04): the frd `CONTACT` block that `*CONTACT FILE CDIS, CSTR` writes
 * (COPEN, CSLIP1, CSLIP2, CPRESS, CSHEAR1, CSHEAR2 at the slave nodes), integrated over the slave faces of each pair.
 */

import type { AnalysisCase, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { ContactPair } from '@core/model/contact';
import type { Vec3 } from '@core/model/vectors';
import { cross3, hypot3, sub3 } from '@lib/vec3';
import { faceNodes, indexMesh, type MeshIndex } from '../thermal/meshGeometry';
import { pairTargetKey } from '../hash/targets';

/** frd block and component names CalculiX writes for CDIS / CSTR. */
export const BLOCK = 'CONTACT';
export const COMPONENTS = ['COPEN', 'CSLIP1', 'CSLIP2', 'CPRESS', 'CSHEAR1', 'CSHEAR2'] as const;

/** A closed slave node slides when its shear reaches this fraction of mu x pressure (llull rule: Coulomb limit within 1 %). */
export const SLIDING_FRACTION = 0.99;

export interface ContactRow {
  readonly pairId: string;
  readonly stepId: string;
  /** CalculiX step number and total time of the stored increment. */
  readonly solverStep: number;
  readonly time: number;
  /** Slave face area (analysis length unit squared) and its closed / sliding parts (tributary corner areas). */
  readonly totalArea: number;
  readonly closedArea: number;
  readonly closedAreaFraction: number;
  readonly slidingAreaFraction: number;
  readonly maxPressure: { readonly value: number; readonly node: number; readonly at: Vec3 } | null;
  /** Pressure averaged over the closed area. */
  readonly meanPressure: number;
  /** Sum of pressure x tributary area (normal contact force estimate). */
  readonly normalForce: number;
  /** Sum of |shear| x tributary area (friction force when the shear has one direction, as on a sliding flat interface). */
  readonly shearForce: number;
  /** Largest penetration = max(0, -COPEN): COPEN < 0 is the overclosure (penetration = pressure / penalty slope on CalculiX 2.21, TECHNICAL_SPEC §13.2). */
  readonly maxPenetration: number;
  readonly maxSlip: number;
  /** Bounding box of the closed slave nodes (analysis length unit), null when the pair is open. */
  readonly closedBox: { readonly min: Vec3; readonly max: Vec3 } | null;
}

type Step = FeResultsArtifact['steps'][number];

/** Corner nodes (first three) of every slave face of `pair` whose corners are all in the mesh, in face-set order. */
export function slaveFaces(index: MeshIndex, mesh: FeMeshArtifact, pair: ContactPair): (readonly [number, number, number])[] {
  const faces: [number, number, number][] = [];
  const key = pairTargetKey(pair.id, 'S');
  for (const [elementId, label] of Object.hasOwn(mesh.faceSets, key) ? (mesh.faceSets[key] ?? []) : []) {
    const element = index.elements.get(elementId);
    const nodes = element === undefined ? null : faceNodes(element, label);
    const [a, b, c] = nodes === null ? [] : nodes.slice(0, 3);
    if (a !== undefined && b !== undefined && c !== undefined && [a, b, c].every((node) => index.coordinates.has(node)))
      faces.push([a, b, c]);
  }
  return faces;
}

/** Tributary area of every slave corner node of `pair` (face area / 3 per corner). */
export function slaveAreas(index: MeshIndex, mesh: FeMeshArtifact, pair: ContactPair): Map<number, number> {
  const areas = new Map<number, number>();
  for (const face of slaveFaces(index, mesh, pair)) {
    const [a, b, c] = [index.coordinates.get(face[0]), index.coordinates.get(face[1]), index.coordinates.get(face[2])];
    if (a === undefined || b === undefined || c === undefined) continue;
    const area = hypot3(cross3(sub3(b, a), sub3(c, a))) / 2;
    for (const node of face) areas.set(node, (areas.get(node) ?? 0) + area / 3);
  }
  return areas;
}

export interface NodeContact {
  /** open: CPRESS not > 0; sliding: |shear| >= 0.99 mu p; closed: pressed on a frictionless pair (it slides freely); sticking: pressed below the Coulomb limit. */
  readonly state: 'open' | 'sticking' | 'sliding' | 'closed';
  readonly pressure: number;
  /** |CSLIP1, CSLIP2|. */
  readonly slip: number;
  /** |CSHEAR1, CSHEAR2|. */
  readonly shear: number;
  /** max(0, -COPEN). */
  readonly penetration: number;
}

/** The one rule for a slave node: `values` are the six CONTACT components at the node (undefined: no entry), `columns` their positions. */
export function nodeContactState(values: readonly number[] | undefined, columns: readonly number[], mu: number | undefined): NodeContact {
  const at = (column: number | undefined): number => (values === undefined || column === undefined ? 0 : (values[column] ?? 0));
  const [open, slip1, slip2, press, shear1, shear2] = columns;
  const pressure = at(press);
  const slip = Math.hypot(at(slip1), at(slip2));
  const shear = Math.hypot(at(shear1), at(shear2));
  const penetration = Math.max(0, -at(open));
  if (!(pressure > 0)) return { state: 'open', pressure: 0, slip, shear, penetration };
  const state = mu === undefined ? 'closed' : shear >= SLIDING_FRACTION * mu * pressure ? 'sliding' : 'sticking';
  return { state, pressure, slip, shear, penetration };
}

function rowOf(
  pair: ContactPair,
  stepId: string,
  step: Step,
  areas: ReadonlyMap<number, number>,
  columns: readonly number[],
  index: MeshIndex,
): ContactRow {
  const field = step.fields[BLOCK];
  let totalArea = 0;
  let closedArea = 0;
  let slidingArea = 0;
  let force = 0;
  let shearForce = 0;
  let maxPenetration = 0;
  let maxSlip = 0;
  let peak: ContactRow['maxPressure'] = null;
  let min: [number, number, number] | null = null;
  let max: [number, number, number] | null = null;
  for (const [node, area] of areas) {
    totalArea += area;
    const contact = nodeContactState(field?.values[String(node)], columns, pair.friction?.mu);
    maxPenetration = Math.max(maxPenetration, contact.penetration);
    maxSlip = Math.max(maxSlip, contact.slip);
    if (contact.state === 'open') continue;
    const pressure = contact.pressure;
    closedArea += area;
    force += pressure * area;
    const at = index.coordinates.get(node) ?? [0, 0, 0];
    if (peak === null || pressure > peak.value) peak = { value: pressure, node, at };
    min = min === null ? [...at] : [Math.min(min[0], at[0]), Math.min(min[1], at[1]), Math.min(min[2], at[2])];
    max = max === null ? [...at] : [Math.max(max[0], at[0]), Math.max(max[1], at[1]), Math.max(max[2], at[2])];
    shearForce += contact.shear * area;
    if (contact.state === 'sliding') slidingArea += area;
  }
  return {
    pairId: pair.id,
    stepId,
    solverStep: step.step,
    time: step.time,
    totalArea,
    closedArea,
    closedAreaFraction: totalArea > 0 ? closedArea / totalArea : 0,
    slidingAreaFraction: totalArea > 0 ? slidingArea / totalArea : 0,
    maxPressure: peak,
    meanPressure: closedArea > 0 ? force / closedArea : 0,
    normalForce: force,
    shearForce,
    maxPenetration,
    maxSlip,
    closedBox: min === null || max === null ? null : { min, max },
  };
}

/**
 * One row per (pair, analysis step) from the last stored increment of each step (`all`: every stored increment), pairs in creation order.
 * Analysis step n is CalculiX step n; a pair inactive in a step (activeSteps) gives no row there.
 * @failure no stored increment carries a CONTACT block with the six components -> CNT_CONTACT_RESULTS_MISSING
 */
export function contactRows(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  increments: 'summary' | 'all' = 'summary',
): ContactRow[] | { readonly code: string; readonly message: string } {
  const settings = analysis.contact;
  const withBlock = results.steps.find((step) => step.fields[BLOCK] !== undefined);
  const components = withBlock?.fields[BLOCK]?.components ?? [];
  const columns = COMPONENTS.map((name) => components.indexOf(name));
  if (withBlock === undefined || columns.some((column) => column < 0))
    return {
      code: 'CNT_CONTACT_RESULTS_MISSING',
      message: `no stored increment has a ${BLOCK} block with ${COMPONENTS.join(', ')} (found: ${components.join(', ') || 'none'})`,
    };
  const index = indexMesh(mesh);
  const rows: ContactRow[] = [];
  for (const pairId of settings?.pairOrder ?? []) {
    const pair = settings?.pairs[pairId];
    if (pair === undefined) continue;
    const areas = slaveAreas(index, mesh, pair);
    (analysis.nonlinear?.stepOrder ?? []).forEach((stepId, position) => {
      if (pair.activeSteps !== undefined && !pair.activeSteps.includes(stepId)) return;
      const stored = results.steps.filter((step) => step.step === position + 1);
      for (const step of increments === 'all' ? stored : stored.slice(-1)) rows.push(rowOf(pair, stepId, step, areas, columns, index));
    });
  }
  return rows;
}
