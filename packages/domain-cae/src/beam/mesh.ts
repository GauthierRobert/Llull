/**
 * Beam mesh (05 §13.x): llull meshes a beam part itself, a structured line of B31 (order 1) or B32 (order 2) elements along its axis, so a beam analysis needs
 * no Netgen. Nodes lie on the axis (analysis units); targets resolve to beam nodes (end faces, edges and points, probes), never to faces.
 */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { minOf } from '@lib/arrayExtrema';
import { add3, cross3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import type { KeyedTarget } from '../hash/targets';
import type { MeshRequest } from '../hash/meshRequest';
import { beamFrameOf, isBeamRefusal, normalToAxis, type BeamFrame } from './geometry';
import {
  JOINT_FRACTION,
  planContacts,
  splitStations,
  stationRegistry,
  structuresOf,
  nearMissText,
  type ContactMove,
  type JointMember,
  type JointUnits,
  type NearMiss,
} from './joints';
import { floatingStructure, jointNotes } from './structure';
import { MIN_SLENDERNESS, sectionDepth, sectionReach, type BeamRefusal } from './section';

/** The beam mesh with the mesh warnings and the notes (joint tolerance, joints, structures) the fea_mesh summary states. */
export interface BeamMeshResult {
  readonly mesh: FeMeshArtifact;
  readonly warnings: string[];
  readonly notes: string[];
}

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
  /** Node ids from the start to the end (a joint node is shared with the parts it joins). */
  readonly nodes: readonly number[];
  /** Axial position (from the start) of the part's end faces as the solid has them: differs from 0 / length where a contact join moved the end, so a target on the original end face still finds the end node. */
  readonly faceAt: readonly [number, number];
  /** Axial position of each of `nodes` from the start (analysis units, ascending): not uniform when the part is split at a T-joint. */
  readonly stations: readonly number[];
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

/** Index of the station (ascending axial positions) nearest to `s`. */
const nearestStation = (stations: readonly number[], s: number): number =>
  stations.reduce((best, station, index) => (Math.abs(station - s) < Math.abs((stations[best] ?? 0) - s) ? index : best), 0);

/** The nodes of `line` one point of a target selects (faces: an end node only; edges away from the ends: the whole line of a rectangular section); null when none. */
function hitOf(line: BeamLine, point: Vec3, kind: PointKind): Hit | 'ambiguous' | null {
  const offset = sub3(point, line.start);
  const s = dot3(offset, line.axis);
  const lateralVector = sub3(offset, scale3(line.axis, s));
  if (len3(lateralVector) > line.reach * REACH_FACTOR + END_FRACTION * line.length) return null;
  const last = line.nodes.length - 1;
  const end = END_FRACTION * line.length;
  const atStart = Math.abs(s) <= end || Math.abs(s - line.faceAt[0]) <= end;
  const atEnd = Math.abs(s - line.length) <= end || Math.abs(s - line.faceAt[1]) <= end;
  const stationPoint = (index: number): Vec3 => add3(line.start, scale3(line.axis, line.stations[index] ?? 0));
  if (kind === 'edge' && line.half !== null) return edgeHit(line, { s, lateralVector, end });
  if (atStart || atEnd) {
    const index = atStart ? 0 : last;
    return { line, indices: [index], distance: len3(sub3(point, stationPoint(index))) };
  }
  if (kind === 'face' || s < 0 || s > line.length) return null;
  // a round section has no long edge: away from its ends an edge target is refused by the caller
  if (kind === 'edge') return null;
  const index = nearestStation(line.stations, s);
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
  if (target.wholeLine === true) {
    // the points only select the part: each must still lie on it
    for (const [field, kind] of KIND_OF)
      for (const given of target[field] ?? []) {
        const point: Vec3 = [given[0] * scale, given[1] * scale, given[2] * scale];
        if (own.every((line) => hitOf(line, point, kind) === null)) return `the ${field} point (${given.join(', ')}) is not on the beam`;
      }
    for (const line of own) for (const node of line.nodes) nodes.add(node);
    return { nodes: [...nodes].sort((a, b) => a - b), residual };
  }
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

/** A validated part before its nodes exist: its frame in analysis units, its element order and the stations it is split at. */
interface Member extends JointMember {
  readonly frame: BeamFrame;
  readonly quadratic: boolean;
  /** Axial stations of the element-chain breakpoints: 0, the T-joints touching the part's interior, the length. */
  readonly stations: readonly number[];
}

/** Refusal-or-members of every part of the request (frames re-read, element caps, quadratic warnings). */
function membersOf(
  doc: CadDocument,
  request: MeshRequest,
  warnings: string[],
):
  | {
      readonly members: Member[];
      readonly tolerance: number;
      readonly moves: ContactMove[];
      readonly nearMisses: NearMiss[];
      readonly units: JointUnits;
      readonly lengths: ReadonlyMap<string, { readonly before: number; readonly after: number }>;
    }
  | BeamRefusal {
  const scale = request.lengthToAnalysis;
  const frames: { readonly entityId: string; readonly frame: BeamFrame }[] = [];
  for (const entityId of request.entityIds) {
    const part = doc.analysis?.cases[request.analysisId]?.parts[entityId];
    const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
    if (part?.kind !== 'beam' || entity === undefined)
      return { code: 'FEA_PART_INVALID', message: `'${entityId}' is not a beam part of '${request.analysisId}'` };
    const frame = beamFrameOf(entity, part);
    if (isBeamRefusal(frame)) return frame;
    frames.push({ entityId, frame });
  }
  const tolerance = JOINT_FRACTION * minOf(frames.map(({ frame }) => sectionDepth(frame.section))) * scale;
  const original: JointMember[] = frames.map(({ entityId, frame }) => ({
    entityId,
    start: scale3(frame.start, scale),
    axis: frame.axis,
    length: frame.length * scale,
    u: frame.orientation,
    half: frame.section.kind === 'rect' ? [(frame.section.width / 2) * scale, (frame.section.height / 2) * scale] : null,
    radius:
      ((frame.section.kind === 'circ' ? frame.section.diameter : frame.section.kind === 'pipe' ? frame.section.outerDiameter : 0) / 2) *
      scale,
    depth: sectionDepth(frame.section) * scale,
  }));
  const units: JointUnits = { tolerance, toDocument: 1 / scale, unit: request.documentUnit };
  const contacts = planContacts(original, units);
  if ('code' in contacts) return contacts;
  const axes = contacts.members;
  const before = new Map(original.map((member) => [member.entityId, member.length]));
  const lengths = new Map(axes.map((axis) => [axis.entityId, { before: before.get(axis.entityId) as number, after: axis.length }]));
  const members: Member[] = [];
  for (const axis of axes) {
    const entry = frames.find((candidate) => candidate.entityId === axis.entityId);
    if (entry === undefined) continue;
    const { frame, entityId } = entry;
    const depth = sectionDepth(frame.section) * scale;
    if (!(axis.length >= MIN_SLENDERNESS * depth))
      return {
        code: 'FEA_BEAM_NOT_SLENDER',
        message: `'${entityId}': length ${axis.length / scale} after joining it to the part it touches is under ${MIN_SLENDERNESS} section depths (${depth / scale})`,
      };
    // CalculiX 2.21 expands a circular / pipe section from quadratic elements only (B31 is refused for CIRC and PIPE).
    const quadratic = request.controls.order === 2 || frame.section.kind !== 'rect';
    if (request.controls.order === 1 && frame.section.kind !== 'rect')
      warnings.push(
        `beam '${entityId}': ${frame.section.kind} sections need quadratic elements in CalculiX, mesh order 1 is written as B32`,
      );
    const stations = [0, ...splitStations(axis, axes, tolerance), axis.length];
    const size = request.controls.globalSize * scale;
    const count = segmentCounts(stations, size).reduce((sum, each) => sum + each, 0);
    if (count > MAX_ELEMENTS_PER_PART)
      return {
        code: 'FEA_MESH_TOO_LARGE',
        message: `beam '${entityId}' would get ${count} elements at globalSize ${request.controls.globalSize} (cap ${MAX_ELEMENTS_PER_PART}): raise globalSize`,
      };
    const u = normalToAxis(axis.axis, frame.orientation) ?? frame.orientation;
    members.push({ ...axis, u, frame, quadratic, stations });
  }
  return { members, tolerance, moves: contacts.moves, nearMisses: contacts.nearMisses, units, lengths };
}

/** Axial positions of the original end faces of `member` (analysis units): where a contact join moved an end, the solid's face is where it was. */
function faceAt(member: Member, moves: readonly ContactMove[]): readonly [number, number] {
  const at = (end: 'start' | 'end', fallback: number): number => {
    const move = moves.find((candidate) => candidate.entityId === member.entityId && candidate.end === end);
    return move === undefined ? fallback : dot3(sub3(move.from, member.start), member.axis);
  };
  return [at('start', 0), at('end', member.length)];
}

/** Elements of each segment between consecutive `stations`: ceil(segment length / size), at least 1. */
const segmentCounts = (stations: readonly number[], size: number): number[] =>
  stations.slice(1).map((end, index) => Math.max(1, Math.ceil((end - (stations[index] ?? 0)) / size - 1e-9)));

/**
 * Beam mesh of every part of the case (all parts are beams, see `isBeamCase`): element size from `controls.globalSize` (ceil(length / size) elements per segment, at
 * least 1), order 1 -> B31, order 2 -> B32 (circular and pipe sections are always B32). Parts whose axes meet (an end within the joint tolerance of an end or of
 * the interior of another part) share one node there, a rigid joint (see `joints.ts`); a part touched in its interior is split into segments at the joint; an end inside the
 * section outline of a non-parallel part is first moved onto that part's axis (contact join).
 * Targets: `C_`, `L_`, `P_`, `N_`, `S_` keys resolve to the nearest beam nodes (a per-length line load: every node of its part); refinements (`R_`) are ignored and said so.
 * @invariant deterministic; node and element ids run from 1 over the parts in analysis order (a joint node keeps the id of the first part that created it); no face sets; `joints` lists every shared node
 * @failure a part that no longer fits its stored axis / 1-axis -> FEA_BEAM_AXIS_INVALID / FEA_BEAM_ORIENTATION_INVALID / FEA_BEAM_NOT_PRISM; more than 5000 elements in a part -> FEA_MESH_TOO_LARGE;
 *   a target that finds no beam node -> FEA_TARGET_UNRESOLVED; an edge point as near an end edge as a long edge -> FEA_TARGET_AMBIGUOUS;
 *   an end that just misses another part (within one section depth, not joined) -> FEA_BEAM_JOINT_NEAR_MISS; a structure whose constraints leave a rigid-body motion free -> FEA_BEAM_STRUCTURE_FLOATING;
 *   a member shortened below 2 depths by a contact join -> FEA_BEAM_NOT_SLENDER
 */
export function buildBeamMesh(doc: CadDocument, request: MeshRequest): BeamMeshResult | BeamRefusal {
  const scale = request.lengthToAnalysis;
  const warnings: string[] = [];
  const planned = membersOf(doc, request, warnings);
  if ('code' in planned) return planned;
  const { members, tolerance } = planned;
  const nodes: [number, number, number, number][] = [];
  const blocks: FeMeshArtifact['blocks'][number][] = [];
  const lines: BeamLine[] = [];
  const registry = stationRegistry(tolerance);
  let elementId = 0;
  for (const member of members) {
    const perElement = member.quadratic ? 2 : 1;
    const counts = segmentCounts(member.stations, request.controls.globalSize * scale);
    const created = (point: Vec3): number => {
      nodes.push([nodes.length + 1, snap(point[0], member.length), snap(point[1], member.length), snap(point[2], member.length)]);
      return nodes.length;
    };
    const chain: number[] = [];
    const along: number[] = [];
    counts.forEach((count, segment) => {
      const [from, to] = [member.stations[segment] ?? 0, member.stations[segment + 1] ?? member.length];
      const steps = count * perElement;
      for (let index = segment === 0 ? 0 : 1; index <= steps; index++) {
        const station = from + ((to - from) * index) / steps;
        const point = add3(member.start, scale3(member.axis, station));
        const boundary = index === 0 || index === steps;
        chain.push(boundary ? registry.node(point, member.entityId, created) : created(point));
        along.push(station);
      }
    });
    const elements: number[][] = [];
    for (let element = 0; element < (chain.length - 1) / perElement; element++)
      elements.push([++elementId, ...chain.slice(element * perElement, element * perElement + perElement + 1)]);
    blocks.push({ type: member.quadratic ? 'B32' : 'B31', entityId: member.entityId, elements });
    lines.push({
      entityId: member.entityId,
      start: member.start,
      axis: member.axis,
      length: member.length,
      u: member.u,
      v: cross3(member.axis, member.u),
      half: member.half,
      reach: sectionReach(member.frame.section) * scale,
      nodes: chain,
      faceAt: faceAt(member, planned.moves),
      stations: along,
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
  const structures = structuresOf(new Map(lines.map((line) => [line.entityId, line.nodes])));
  const positions = new Map(nodes.map(([id, x, y, z]): [number, Vec3] => [id, [x, y, z]]));
  const floating = floatingStructure(
    doc,
    request,
    structures,
    nodeSets,
    new Map(lines.map((line) => [line.entityId, line.nodes])),
    positions,
  );
  if (floating !== null) {
    const miss = planned.nearMisses.find((candidate) => [candidate.member, candidate.other].some((part) => floating.parts.includes(part)));
    if (miss !== undefined) return { code: 'FEA_BEAM_JOINT_NEAR_MISS', message: nearMissText(miss, planned.units, true) };
    return { code: floating.code, message: floating.message };
  }
  for (const miss of planned.nearMisses) warnings.push(`FEA_BEAM_JOINT_NEAR_MISS: ${nearMissText(miss, planned.units, false)}`);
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
  return {
    mesh,
    warnings,
    notes: jointNotes(registry.joints(), structures, tolerance, request, { moves: planned.moves, lengths: planned.lengths }),
  };
}
