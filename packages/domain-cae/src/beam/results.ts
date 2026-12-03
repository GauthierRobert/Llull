/**
 * Beam results (05 §13.x). CalculiX expands every B31 / B32 beam into 3D volume elements (C3D8I / C3D20) and writes the .frd on the EXPANDED nodes only
 * (new node numbers; the beam nodes themselves are not in it). The expanded nodes of one beam node are found geometrically: the .frd nodes whose
 * undeformed position is in the section plane of the beam node and inside the real section outline (in the section 1 / 2 axes), nearest beam node over all parts. The mesh node then
 * carries the mean over them for every field (for displacements: the axis translation; the section rotation averages out) and, for STRESS, the
 * stress tensor of the expanded node with the largest von Mises (the peak section stress). Rotations and section forces are not read back.
 */

import type { BeamSection, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { minOf } from '@lib/arrayExtrema';
import { cross3, dot3, len3, normalize3, sub3 } from '@lib/vec3';
import { buildDeckContext } from '../decks/context';
import { vonMises } from '../results/fields';
import { parseFrdNodes } from '../shell/shellResults';
import { beamFrameOf } from './geometry';

type Steps = FeResultsArtifact['steps'];

/** Element types of beam blocks. */
const BEAM_TYPES: ReadonlySet<string> = new Set(['B31', 'B32']);
/** The .frd writes coordinates with 6 significant digits: a printed value is within this relative error of the true one (with margin). */
const FRD_RELATIVE_ERROR = 1e-5;
/** An expanded node lies on a beam node's section plane within this fraction of the station spacing (plus the print error). */
const STATION_FRACTION = 1e-3;
/** An expanded node lies in the section within this fraction of the section size outside its outline (plus the print error). */
const SECTION_FRACTION = 1e-3;

interface BeamNodes {
  /** Node ids along the part from its start to its end (a joint node is also in the lists of the parts it joins). */
  readonly ids: readonly number[];
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
  readonly section: BeamSection;
  /** Axial position of each of `ids` from the start (ascending; not uniform when the part is split at a T-joint). */
  readonly stations: readonly number[];
  /** Smallest spacing between neighbouring stations: the station tolerance is a fraction of it. */
  readonly step: number;
  /** Positions of `ids` (analysis units). */
  readonly at: ReadonlyMap<number, Vec3>;
}

/** Node ids of a beam block in order along the part (consecutive elements share their end node). */
const chainOf = (block: FeMeshArtifact['blocks'][number]): number[] =>
  block.elements.flatMap((element, index) => (index === 0 ? element.slice(1) : element.slice(2)));

function beamNodesOf(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
): BeamNodes[] | { readonly code: string; readonly message: string } {
  if (!mesh.blocks.some((block) => BEAM_TYPES.has(block.type))) return [];
  const ctx = buildDeckContext(doc, analysisId, mesh);
  if (ctx === null) return [];
  const at = new Map(mesh.nodes.map(([id, x, y, z]) => [id, [x, y, z] as Vec3]));
  const parts: BeamNodes[] = [];
  for (const block of mesh.blocks) {
    const idealization = ctx.analysis.parts[block.entityId];
    const entity = Object.hasOwn(doc.entities, block.entityId) ? doc.entities[block.entityId] : undefined;
    if (!BEAM_TYPES.has(block.type) || idealization?.kind !== 'beam' || entity === undefined) continue;
    const frame = beamFrameOf(entity, idealization);
    if ('code' in frame) return { code: 'FEA_BEAM_RESULTS_UNMAPPED', message: frame.message };
    const ids = chainOf(block);
    const first = at.get(ids.at(0) as number);
    const last = at.get(ids.at(-1) as number);
    if (first === undefined || last === undefined || ids.length < 2) continue;
    const axis = normalize3(sub3(last, first));
    const stations = ids.map((id) => dot3(sub3(at.get(id) ?? first, first), axis));
    const scale = ctx.lengthToAnalysis;
    const section: BeamSection =
      frame.section.kind === 'rect'
        ? { kind: 'rect', width: frame.section.width * scale, height: frame.section.height * scale }
        : frame.section.kind === 'circ'
          ? { kind: 'circ', diameter: frame.section.diameter * scale }
          : { kind: 'pipe', outerDiameter: frame.section.outerDiameter * scale, wallThickness: frame.section.wallThickness * scale };
    parts.push({
      ids,
      start: first,
      axis,
      u: frame.orientation,
      v: cross3(axis, frame.orientation),
      section,
      stations,
      step: minOf(stations.slice(1).map((station, index) => station - (stations[index] ?? 0))),
      at: new Map(ids.map((id) => [id, at.get(id) ?? first])),
    });
  }
  return parts;
}

/** Index of the station nearest to `s` (binary search: stations ascend). */
function nearestStation(stations: readonly number[], s: number): number {
  const gap = (index: number): number => Math.abs(s - (stations[index] as number));
  let low = 0;
  let high = stations.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if ((stations[mid] as number) <= s) low = mid;
    else high = mid;
  }
  return gap(low) <= gap(high) ? low : high;
}

/** Half sizes of the region CalculiX 2.21 expands a section to (a pipe: the square of its outer diameter, a circle: its radius on every side). */
function halfSizes(section: BeamSection): readonly [number, number] {
  if (section.kind === 'rect') return [section.width / 2, section.height / 2];
  const radius = (section.kind === 'circ' ? section.diameter : section.outerDiameter) / 2;
  return [radius, radius];
}

/**
 * The expanded .frd node ids of every beam node: each .frd node that is not a mesh node goes to the beam node (of any part) it sits on, i.e. in the
 * section plane of a station (axial offset within `STATION_FRACTION` of the spacing) and inside the real section outline in the 1 / 2 axes of that part
 * (a pipe: its outer square); where two parts claim a node the nearer station wins. Tolerances add the .frd print error (6 digits, relative to the coordinate).
 */
function sectionNodes(parts: readonly BeamNodes[], mesh: FeMeshArtifact, frdNodes: ReadonlyMap<number, Vec3>): Map<number, number[]> {
  const meshIds = new Set(mesh.nodes.map(([id]) => id));
  const found = new Map<number, number[]>();
  for (const [id, point] of frdNodes) {
    if (meshIds.has(id)) continue;
    const printError = FRD_RELATIVE_ERROR * Math.max(Math.abs(point[0]), Math.abs(point[1]), Math.abs(point[2]));
    let best: { readonly node: number; readonly distance: number } | null = null;
    for (const part of parts) {
      const offset = sub3(point, part.start);
      const s = dot3(offset, part.axis);
      const station = nearestStation(part.stations, s);
      const node = part.ids[station];
      const at = node === undefined ? undefined : part.at.get(node);
      if (node === undefined || at === undefined || Math.abs(s - (part.stations[station] ?? 0)) > STATION_FRACTION * part.step + printError)
        continue;
      const [halfU, halfV] = halfSizes(part.section);
      const slack = SECTION_FRACTION * Math.max(halfU, halfV) + printError;
      const du = Math.abs(dot3(offset, part.u));
      const dv = Math.abs(dot3(offset, part.v));
      if (du > halfU + slack || dv > halfV + slack) continue;
      const distance = len3(sub3(point, at));
      if (best === null || distance < best.distance) best = { node, distance };
    }
    if (best !== null) found.set(best.node, [...(found.get(best.node) ?? []), id]);
  }
  return found;
}

/**
 * Result steps on the beam mesh nodes for a mesh with beam parts (unchanged steps when it has none).
 * @invariant only mesh node ids remain in every field; STRESS of a beam node is the expanded-node tensor of largest von Mises, every other field the mean
 * @failure a beam node with no expanded section nodes and no value under its own number -> FEA_BEAM_RESULTS_UNMAPPED
 */
export function mapBeamResults(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  steps: Steps,
  frdText: string,
): { readonly steps: Steps } | { readonly code: string; readonly message: string } {
  const parts = beamNodesOf(doc, analysisId, mesh);
  if ('code' in parts) return parts;
  if (parts.length === 0) return { steps };
  const sections = sectionNodes(parts, mesh, parseFrdNodes(frdText));
  const ownDisplacement = steps[0]?.fields['DISP']?.values ?? {};
  const unmapped = parts.flatMap((part) => part.ids).filter((node) => !sections.has(node) && !Object.hasOwn(ownDisplacement, String(node)));
  if (unmapped.length > 0)
    return {
      code: 'FEA_BEAM_RESULTS_UNMAPPED',
      message: `${unmapped.length} beam node(s) (first ${unmapped.slice(0, 5).join(', ')}) have no expanded section nodes in the .frd and no displacement under their own number`,
    };
  const mapped = steps.map((step) => {
    const fields: Record<string, { components: readonly string[]; values: Record<string, readonly number[]> }> = {};
    for (const [name, field] of Object.entries(step.fields)) {
      const values: Record<string, readonly number[]> = {};
      for (const [node, ids] of sections) {
        const rows = ids.flatMap((id) => (Object.hasOwn(field.values, String(id)) ? [field.values[String(id)] ?? []] : []));
        if (rows.length === 0) continue;
        values[String(node)] =
          name === 'STRESS'
            ? rows.reduce((peak, row) => (vonMises(row) > vonMises(peak) ? row : peak), rows[0] ?? [])
            : (rows[0]?.map((_, component) => rows.reduce((sum, row) => sum + (row[component] ?? 0), 0) / rows.length) ?? []);
      }
      for (const part of parts)
        for (const node of part.ids)
          if (!Object.hasOwn(values, String(node)) && Object.hasOwn(field.values, String(node)))
            values[String(node)] = field.values[String(node)] ?? [];
      fields[name] = { components: field.components, values };
    }
    return { ...step, fields };
  });
  return { steps: mapped };
}
