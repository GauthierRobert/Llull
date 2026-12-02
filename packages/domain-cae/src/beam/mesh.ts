/**
 * Beam mesh (05 §13.x): llull meshes a beam part itself, a structured line of B31 (order 1) or B32 (order 2) elements along its axis, so a beam analysis needs
 * no Netgen. Nodes lie on the axis (analysis units); targets resolve to beam nodes (end faces, edges and points, probes), never to faces.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import type { KeyedTarget } from '../hash/targets';
import type { MeshRequest } from '../hash/meshRequest';
import { beamFrameOf, isBeamRefusal } from './geometry';
import { sectionReach, type BeamRefusal } from './section';

const BEAM_MESHER = 'llull-beam';
const BEAM_MESHER_VERSION = '1';

/** Most elements one beam part may get (a guard against a size typo). */
const MAX_ELEMENTS_PER_PART = 5000;
/** A point is on an end face when its axial distance to the end is within this fraction of the length (named default, reported in the refusal text). */
const END_FRACTION = 1e-3;
/** A point is inside the section reach when its lateral distance is within this factor of it (named default). */
const REACH_FACTOR = 1.001;

/** Rounding noise of a rotated axis (below 1e-12 of the length) written as an exact 0. */
const snap = (value: number, length: number): number => (Math.abs(value) < 1e-12 * length ? 0 : value);

interface BeamLine {
  readonly entityId: string;
  readonly start: Vec3;
  readonly axis: Vec3;
  /** Section local 1-axis and 2-axis (axis x 1-axis), unit. */
  readonly u: Vec3;
  readonly v: Vec3;
  /** Half sides of a rectangular section (analysis units), null for a round one (no long edges). */
  readonly half: readonly [number, number] | null;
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
  /** Station indices of the nodes the point selects (one node, or every node for a point on a long edge). */
  readonly indices: readonly number[];
  readonly distance: number;
}

type PointKind = 'face' | 'edge' | 'point';

/**
 * Edge target on a rectangular section: the nearest edge of the part. Distance to the nearest long edge = hypot(halfU - |pu|, halfV - |pv|) in section
 * coordinates; to the nearest end-face edge = hypot(axial distance to the nearer end, distance to the section outline). The nearer one wins (a long edge: every
 * node, an end edge: the end node); a gap within the end tolerance (capped at END_FRACTION of the smaller half side, so a slender bar keeps its end edges) is ambiguous.
 */
function edgeHit(line: BeamLine, at: { readonly s: number; readonly lateralVector: Vec3; readonly end: number }): Hit | 'ambiguous' | null {
  const { s, lateralVector, end } = at;
  if (line.half === null || s < -end || s > line.length + end) return null;
  const [halfU, halfV] = line.half;
  const pu = Math.abs(dot3(lateralVector, line.u));
  const pv = Math.abs(dot3(lateralVector, line.v));
  const inside = halfU - pu >= 0 && halfV - pv >= 0;
  const outline = inside ? Math.min(halfU - pu, halfV - pv) : Math.hypot(Math.max(pu - halfU, 0), Math.max(pv - halfV, 0));
  const alongEnd = Math.max(0, Math.min(s, line.length - s));
  const endDistance = Math.hypot(alongEnd, outline);
  const longDistance = Math.hypot(halfU - pu, halfV - pv);
  if (Math.abs(longDistance - endDistance) <= Math.min(end, END_FRACTION * Math.min(halfU, halfV))) return 'ambiguous';
  if (longDistance < endDistance) return { line, indices: line.nodes.map((_, index) => index), distance: longDistance };
  const index = s < line.length - s ? 0 : line.nodes.length - 1;
  return { line, indices: [index], distance: endDistance };
}

/** The nodes of `line` one point of a target selects (faces: an end node only; edges away from the ends: the whole line of a rectangular section); null when none. */
function hitOf(line: BeamLine, point: Vec3, kind: PointKind): Hit | 'ambiguous' | null {
  const offset = sub3(point, line.start);
  const s = dot3(offset, line.axis);
  const lateralVector = sub3(offset, scale3(line.axis, s));
  if (len3(lateralVector) > line.reach * REACH_FACTOR + END_FRACTION * line.length) return null;
  const last = line.nodes.length - 1;
  const step = line.length / last;
  const end = END_FRACTION * line.length;
  const atStart = Math.abs(s) <= end;
  const atEnd = Math.abs(s - line.length) <= end;
  const stationPoint = (index: number): Vec3 => add3(line.start, scale3(line.axis, index * step));
  if (kind === 'edge' && line.half !== null) return edgeHit(line, { s, lateralVector, end });
  if (atStart || atEnd) {
    const index = atStart ? 0 : last;
    return { line, indices: [index], distance: len3(sub3(point, stationPoint(index))) };
  }
  if (kind === 'face' || s < 0 || s > line.length) return null;
  // a round section has no long edge: away from its ends an edge target is refused by the caller
  if (kind === 'edge') return null;
  const index = Math.min(last, Math.max(0, Math.round(s / step)));
  return { line, indices: [index], distance: len3(sub3(point, stationPoint(index))) };
}

const KIND_OF: readonly ['facesNear' | 'edgesNear' | 'pointsNear', PointKind][] = [
  ['facesNear', 'face'],
  ['edgesNear', 'edge'],
  ['pointsNear', 'point'],
];

/** Nodes of `target`: the beam nodes of each of its points; a reason when one point finds none. */
function resolveTarget(
  lines: readonly BeamLine[],
  target: KeyedTarget,
  scale: number,
): { readonly nodes: number[]; readonly residual: number } | string | { readonly ambiguous: string } {
  const own = lines.filter((line) => target.entityId === null || line.entityId === target.entityId);
  if (own.length === 0) return `its entity '${target.entityId ?? ''}' is not a beam part of the analysis`;
  if (target.intersectPlane !== undefined)
    return 'a beam part has no plane target (intersectPlane): target the end face, an edge or a point of the beam';
  const nodes = new Set<number>();
  let residual = 0;
  for (const [field, kind] of KIND_OF) {
    for (const given of target[field] ?? []) {
      const point: Vec3 = [given[0] * scale, given[1] * scale, given[2] * scale];
      const found = own.map((line) => hitOf(line, point, kind));
      if (found.includes('ambiguous'))
        return {
          ambiguous: `the edgesNear point (${given.join(', ')}) is as near an end-face edge as a long edge (within ${END_FRACTION} of the length or of the smaller half side): move it onto the intended edge`,
        };
      const hits = found.flatMap((hit) => (hit === null || hit === 'ambiguous' ? [] : [hit])).sort((a, b) => a.distance - b.distance);
      const best = hits[0];
      if (best === undefined)
        return kind === 'face'
          ? `the facesNear point (${given.join(', ')}) is not on an end face of the beam (within ${END_FRACTION} of its length of an end): loads and supports of a beam sit on its end faces, edges or points`
          : kind === 'edge'
            ? own.some((line) => line.half === null)
              ? `the edgesNear point (${given.join(', ')}) is not on the beam, or is on its round section away from the ends (a round section has no long edge: use pointsNear, or the end rim)`
              : `the edgesNear point (${given.join(', ')}) is not on the beam (farther from its section than the reach of a target)`
            : `the ${field} point (${given.join(', ')}) is not on the beam`;
      for (const index of best.indices) nodes.add(best.line.nodes[index] as number);
      residual = Math.max(residual, best.distance);
    }
  }
  return nodes.size === 0 ? 'it names no point' : { nodes: [...nodes].sort((a, b) => a - b), residual };
}

/**
 * Beam mesh of every part of the case (all parts are beams, see `isBeamCase`): element size from `controls.globalSize` (ceil(length / size) elements, at
 * least 1), order 1 -> B31, order 2 -> B32 (circular and pipe sections are always B32). Targets: `C_`, `L_`, `P_`, `N_`, `S_` keys resolve to the nearest beam nodes; refinements (`R_`) are ignored and said so.
 * @invariant deterministic; node and element ids run from 1 over the parts in analysis order; no face sets
 * @failure more than one beam part -> FEA_BEAM_MULTIPLE_UNSUPPORTED; a part that no longer fits its stored axis / 1-axis -> FEA_BEAM_AXIS_INVALID / FEA_BEAM_ORIENTATION_INVALID / FEA_BEAM_NOT_PRISM; more than 5000 elements in a part ->
 *   FEA_MESH_TOO_LARGE; a target that finds no beam node -> FEA_TARGET_UNRESOLVED; an edge point as near an end edge as a long edge -> FEA_TARGET_AMBIGUOUS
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
  if (request.entityIds.length > 1)
    return {
      code: 'FEA_BEAM_MULTIPLE_UNSUPPORTED',
      message: `analysis '${request.analysisId}' has ${request.entityIds.length} beam parts (${request.entityIds.join(', ')}): beam parts are not connected (no shared nodes, no joints), so one beam part per analysis`,
    };
  for (const entityId of request.entityIds) {
    const part = doc.analysis?.cases[request.analysisId]?.parts[entityId];
    const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
    if (part?.kind !== 'beam' || entity === undefined)
      return { code: 'FEA_PART_INVALID', message: `'${entityId}' is not a beam part of '${request.analysisId}'` };
    const prism = beamFrameOf(entity, part);
    if (isBeamRefusal(prism)) return prism;
    const count = Math.max(1, Math.ceil(prism.length / request.controls.globalSize - 1e-9));
    if (count > MAX_ELEMENTS_PER_PART)
      return {
        code: 'FEA_MESH_TOO_LARGE',
        message: `beam '${entityId}' would get ${count} elements at globalSize ${request.controls.globalSize} (cap ${MAX_ELEMENTS_PER_PART}): raise globalSize`,
      };
    // CalculiX 2.21 expands a circular / pipe section from quadratic elements only (B31 is refused for CIRC and PIPE).
    const quadratic = order === 2 || prism.section.kind !== 'rect';
    if (order === 1 && prism.section.kind !== 'rect')
      warnings.push(
        `beam '${entityId}': ${prism.section.kind} sections need quadratic elements in CalculiX, mesh order 1 is written as B32`,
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
      u: prism.orientation,
      v: cross3(prism.axis, prism.orientation),
      half: prism.section.kind === 'rect' ? [(prism.section.width / 2) * scale, (prism.section.height / 2) * scale] : null,
      reach: sectionReach(prism.section) * scale,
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
    if ('ambiguous' in found)
      return { code: 'FEA_TARGET_AMBIGUOUS', message: `target '${target.key}' (${target.entityId ?? 'probe'}): ${found.ambiguous}` };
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
