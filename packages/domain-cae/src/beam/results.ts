/**
 * Beam results (05 §13.x). CalculiX expands every B31 / B32 beam into 3D volume elements (C3D8I / C3D20) and writes the .frd on the EXPANDED nodes only
 * (new node numbers; the beam nodes themselves are not in it). The expanded nodes of one beam node are found geometrically: the .frd nodes whose
 * undeformed position is in the section plane of the beam node (axial offset ~ 0) and within the section's reach of the axis. The mesh node then
 * carries the mean over them for every field (for displacements: the axis translation; the section rotation averages out) and, for STRESS, the
 * stress tensor of the expanded node with the largest von Mises (the peak section stress). Rotations and section forces are not read back.
 */

import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { dot3, len3, normalize3, scale3, sub3 } from '@lib/vec3';
import { buildDeckContext } from '../decks/context';
import { vonMises } from '../results/fields';
import { parseFrdNodes } from '../shell/shellResults';
import { sectionReach } from './section';

type Steps = FeResultsArtifact['steps'];

/** Lateral reach factor and axial tolerances (see below): the .frd writes 6 significant digits. */
const REACH_FACTOR = 1.001;
const AXIAL_REL = 1e-3;
/** Element types of beam blocks. */
const BEAM_TYPES: ReadonlySet<string> = new Set(['B31', 'B32']);

interface BeamNodes {
  readonly ids: readonly number[];
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly length: number;
  readonly reach: number;
  readonly step: number;
}

function beamNodesOf(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact): BeamNodes[] {
  if (!mesh.blocks.some((block) => BEAM_TYPES.has(block.type))) return [];
  const ctx = buildDeckContext(doc, analysisId, mesh);
  if (ctx === null) return [];
  const at = new Map(mesh.nodes.map(([id, x, y, z]) => [id, [x, y, z] as Vec3]));
  const parts: BeamNodes[] = [];
  for (const block of mesh.blocks) {
    const idealization = ctx.analysis.parts[block.entityId];
    if (!BEAM_TYPES.has(block.type) || idealization?.kind !== 'beam') continue;
    const ids = [...new Set(block.elements.flatMap((element) => element.slice(1)))].sort((a, b) => a - b);
    const first = at.get(ids.at(0) as number);
    const last = at.get(ids.at(-1) as number);
    if (first === undefined || last === undefined || ids.length < 2) continue;
    const length = len3(sub3(last, first));
    parts.push({
      ids,
      start: first,
      axis: normalize3(sub3(last, first)),
      length,
      reach: sectionReach(idealization.section) * ctx.lengthToAnalysis,
      step: length / (ids.length - 1),
    });
  }
  return parts;
}

/** Expanded .frd node ids of every beam node: nodes in its section plane within the section reach, each used once. */
function sectionNodes(parts: readonly BeamNodes[], mesh: FeMeshArtifact, frdNodes: ReadonlyMap<number, Vec3>): Map<number, number[]> {
  const meshIds = new Set(mesh.nodes.map(([id]) => id));
  const found = new Map<number, number[]>();
  const taken = new Set<number>();
  for (const part of parts) {
    const stations = new Map<number, number[]>();
    for (const [id, point] of frdNodes) {
      if (meshIds.has(id) || taken.has(id)) continue;
      const offset = sub3(point, part.start);
      const s = dot3(offset, part.axis);
      if (len3(sub3(offset, scale3(part.axis, s))) > part.reach * REACH_FACTOR) continue;
      const station = Math.round(s / part.step);
      if (Math.abs(s - station * part.step) > AXIAL_REL * part.step) continue;
      stations.set(station, [...(stations.get(station) ?? []), id]);
    }
    part.ids.forEach((node, station) => {
      const section = stations.get(station);
      if (section === undefined) return;
      for (const id of section) taken.add(id);
      found.set(node, section);
    });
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
