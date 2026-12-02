/**
 * Beam mesh (05 §13.x): llull meshes a beam part itself, a structured line of B31 (order 1) or B32 (order 2) elements along its axis, so a beam analysis needs
 * no Netgen. Nodes lie on the axis (analysis units); targets resolve to beam nodes (end faces, edges and points, probes), never to faces.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import type { KeyedTarget } from '../hash/targets';
import type { MeshRequest } from '../hash/meshRequest';
import { isBeamRefusal, beamPrismOf, type BeamRefusal } from './geometry';
import { sectionReach } from './section';

const BEAM_MESHER = 'llull-beam';
const BEAM_MESHER_VERSION = '1';

/** Most elements one beam part may get (a guard against a size typo). */
const MAX_ELEMENTS_PER_PART = 5000;
/** A point is on an end face when its axial distance to the end is within this fraction of the length. */
const END_FRACTION = 1e-3;
/** A point is inside the section reach when its lateral distance is within this factor of it. */
const REACH_FACTOR = 1.001;

/** Rounding noise of a rotated axis (below 1e-12 of the length) written as an exact 0. */
const snap = (value: number, length: number): number => (Math.abs(value) < 1e-12 * length ? 0 : value);

interface BeamLine {
  readonly entityId: string;
  readonly start: Vec3;
  readonly axis: Vec3;
  /** Analysis units. */
  readonly length: number;
  readonly reach: number;
  /** Node ids from the start to the end. */
  readonly nodes: readonly number[];
}

/** Every part of the analysis is a beam: the case llull meshes itself. */
export function isBeamCase(doc: CadDocument, analysisId: string): boolean {
  const parts = Object.values(doc.analysis?.cases[analysisId]?.parts ?? {});
  return parts.length > 0 && parts.every((part) => part.kind === 'beam');
}

interface Hit {
  readonly line: BeamLine;
  readonly index: number;
  readonly distance: number;
}

/** Axial and lateral coordinates of `point` on `line`, analysis units. */
function coordinatesOn(line: BeamLine, point: Vec3): { readonly s: number; readonly lateral: number } {
  const offset = sub3(point, line.start);
  const s = dot3(offset, line.axis);
  return { s, lateral: len3(sub3(offset, scale3(line.axis, s))) };
}

/** The node of `line` for one point of a target kind (faces: an end node only), or null when the point is not on the beam. */
function hitOf(line: BeamLine, point: Vec3, kind: 'face' | 'any'): Hit | null {
  const { s, lateral } = coordinatesOn(line, point);
  if (lateral > line.reach * REACH_FACTOR + END_FRACTION * line.length) return null;
  const last = line.nodes.length - 1;
  const step = line.length / last;
  const end = END_FRACTION * line.length;
  if (kind === 'face') {
    if (Math.abs(s) <= end) return { line, index: 0, distance: Math.abs(s) };
    return Math.abs(s - line.length) <= end ? { line, index: last, distance: Math.abs(s - line.length) } : null;
  }
  if (s < -end || s > line.length + end) return null;
  const index = Math.min(last, Math.max(0, Math.round(s / step)));
  return { line, index, distance: Math.abs(s - index * step) };
}

const KIND_OF: readonly ['facesNear' | 'edgesNear' | 'pointsNear', 'face' | 'any'][] = [
  ['facesNear', 'face'],
  ['edgesNear', 'any'],
  ['pointsNear', 'any'],
];

/** Nodes of `target`: the beam node of each of its points; null with a reason when one point finds none. */
function resolveTarget(
  lines: readonly BeamLine[],
  target: KeyedTarget,
  scale: number,
): { readonly nodes: number[]; readonly residual: number } | string {
  const own = lines.filter((line) => target.entityId === null || line.entityId === target.entityId);
  if (own.length === 0) return `its entity '${target.entityId ?? ''}' is not a beam part of the analysis`;
  if (target.intersectPlane !== undefined)
    return 'a beam part has no plane target (intersectPlane): target the end face, an edge or a point of the beam';
  const nodes = new Set<number>();
  let residual = 0;
  for (const [field, kind] of KIND_OF) {
    for (const given of target[field] ?? []) {
      const point: Vec3 = [given[0] * scale, given[1] * scale, given[2] * scale];
      const hits = own.flatMap((line) => hitOf(line, point, kind) ?? []).sort((a, b) => a.distance - b.distance);
      const best = hits[0];
      if (best === undefined)
        return kind === 'face'
          ? `the facesNear point (${given.join(', ')}) is not on an end face of the beam: loads and supports of a beam sit on its end faces, edges or points`
          : `the ${field} point (${given.join(', ')}) is not on the beam`;
      const node = best.line.nodes[best.index] ?? 0;
      nodes.add(node);
      residual = Math.max(residual, best.distance);
    }
  }
  return nodes.size === 0 ? 'it names no point' : { nodes: [...nodes].sort((a, b) => a - b), residual };
}

/**
 * Beam mesh of every part of the case (all parts are beams, see `isBeamCase`): element size from `controls.globalSize` (ceil(length / size) elements, at
 * least 1), order 1 -> B31, order 2 -> B32 (circular and pipe sections are always B32). Targets: `C_`, `L_`, `P_`, `N_`, `S_` keys resolve to the nearest beam nodes; refinements (`R_`) are ignored and said so.
 * @invariant deterministic; node and element ids run from 1 over the parts in analysis order; no face sets
 * @failure a part that is no longer a prism along its stored axis -> FEA_BEAM_AXIS_INVALID / FEA_BEAM_NOT_PRISM; more than 5000 elements in a part ->
 *   FEA_MESH_TOO_LARGE; a target that finds no beam node -> FEA_TARGET_UNRESOLVED
 */
export function buildBeamMesh(
  doc: CadDocument,
  request: MeshRequest,
): { readonly mesh: FeMeshArtifact; readonly warnings: string[] } | BeamRefusal {
  const scale = request.lengthToAnalysis;
  const order = request.controls.order;
  const warnings: string[] = [];
  const nodes: [number, number, number, number][] = [];
  const blocks: FeMeshArtifact['blocks'][number][] = [];
  const lines: BeamLine[] = [];
  let elementId = 0;
  for (const entityId of request.entityIds) {
    const part = doc.analysis?.cases[request.analysisId]?.parts[entityId];
    const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
    if (part?.kind !== 'beam' || entity === undefined)
      return { code: 'FEA_PART_INVALID', message: `'${entityId}' is not a beam part of '${request.analysisId}'` };
    const prism = beamPrismOf(entity, part.axis);
    if (isBeamRefusal(prism))
      return { code: prism.code, message: `${prism.message} (the part changed since set_part_idealization: set it again)` };
    const count = Math.max(1, Math.ceil(prism.length / request.controls.globalSize - 1e-9));
    if (count > MAX_ELEMENTS_PER_PART)
      return {
        code: 'FEA_MESH_TOO_LARGE',
        message: `beam '${entityId}' would get ${count} elements at globalSize ${request.controls.globalSize} (cap ${MAX_ELEMENTS_PER_PART}): raise globalSize`,
      };
    // CalculiX 2.21 expands a circular / pipe section from quadratic elements only (B31 is refused for CIRC and PIPE).
    const quadratic = order === 2 || part.section.kind !== 'rect';
    if (order === 1 && part.section.kind !== 'rect')
      warnings.push(
        `beam '${entityId}': ${part.section.kind} sections need quadratic elements in CalculiX, mesh order 1 is written as B32`,
      );
    const perElement = quadratic ? 2 : 1;
    const total = count * perElement + 1;
    const first = nodes.length + 1;
    const length = prism.length * scale;
    const start = scale3(prism.start, scale);
    for (let index = 0; index < total; index++) {
      const point = add3(start, scale3(prism.axis, (length * index) / (total - 1)));
      nodes.push([first + index, snap(point[0], length), snap(point[1], length), snap(point[2], length)]);
    }
    const elements: number[][] = [];
    for (let element = 0; element < count; element++) {
      const base = first + element * perElement;
      elements.push([++elementId, ...Array.from({ length: perElement + 1 }, (_, k) => base + k)]);
    }
    blocks.push({ type: quadratic ? 'B32' : 'B31', entityId, elements });
    lines.push({
      entityId,
      start,
      axis: prism.axis,
      length,
      reach: sectionReach(part.section) * scale,
      nodes: Array.from({ length: total }, (_, k) => first + k),
    });
  }
  const nodeSets: Record<string, number[]> = {};
  const targets: Record<string, { residual: number }> = {};
  for (const target of request.targets) {
    if (target.key.startsWith('R_')) continue;
    const found = resolveTarget(lines, target, scale);
    if (typeof found === 'string')
      return { code: 'FEA_TARGET_UNRESOLVED', message: `target '${target.key}' (${target.entityId ?? 'probe'}): ${found}` };
    nodeSets[target.key] = found.nodes;
    targets[target.key] = { residual: found.residual };
  }
  if (request.controls.refinements.length > 0)
    warnings.push('local mesh refinements are ignored for beam parts (a structured line of elements)');
  const mesh: FeMeshArtifact = {
    kind: 'fe_mesh',
    unitSystem: request.unitSystem,
    mesher: BEAM_MESHER,
    mesherVersion: BEAM_MESHER_VERSION,
    inputHash: request.inputHash,
    nodes,
    blocks,
    nodeSets,
    faceSets: {},
    targets,
  };
  return { mesh, warnings };
}
