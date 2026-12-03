/**
 * Beam section forces and moments at read time (05 §13.x): the stored element means (`sectionMeans.ts`, integrated from CalculiX's integration-point stresses at solve time) and the
 * element end values by statics with the loads known inside each element (`elementLoads.ts`, `forceEnds.ts`): a point load or moment on a B32 mid node, the gravity / inertial body force.
 * A mid node held by a support carries an unknown reaction: that element's ends are the element mean with the slope and are flagged `endsUnreliable`.
 */

import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { dot3, sub3 } from '@lib/vec3';
import { buildDeckContext, type DeckContext } from '../decks/context';
import { bodyForcePerLength, beamLoadModel, type BeamLoadModel } from './elementLoads';
import { endsByStatics, type InnerLoads } from './forceEnds';
import { type BeamNodes, beamNodesOf } from './results';
import { sectionRule } from './sectionRule';
import type { SectionComponents } from './sectionMeans';

export const SECTION_COMPONENTS = ['N', 'V1', 'V2', 'T', 'M1', 'M2'] as const;

export interface BeamElementForces {
  readonly entityId: string;
  readonly element: number;
  /** The element's end nodes in its own order; `start` is at the first, `end` at the last. */
  readonly nodes: readonly [number, number];
  readonly start: SectionComponents;
  readonly end: SectionComponents;
  /** Set when the end values are only the element mean with the slope (a support on the element's mid node, or a load term statics cannot apply): why. */
  readonly endsUnreliable?: string;
}

export interface BeamForcesResult {
  readonly elements: readonly BeamElementForces[];
  /** Parts whose forces are not available (name and reason); the others are in `elements`. */
  readonly skipped: readonly { readonly entityId: string; readonly reason: string }[];
  /** World unit vectors of each part's section frame: axis (N, T, M about it), 1-axis (V1, M1), 2-axis (V2, M2). */
  readonly frames: readonly { readonly entityId: string; readonly axis: Vec3; readonly axis1: Vec3; readonly axis2: Vec3 }[];
}

type Failure = { readonly code: string; readonly message: string };
const unavailable = (message: string): Failure => ({ code: 'FEA_BEAM_FORCES_UNAVAILABLE', message });

const components = (part: BeamNodes, vector: Vec3): [number, number, number] => [
  dot3(vector, part.axis),
  dot3(vector, part.u),
  dot3(vector, part.v),
];

/** Loads inside one element (its mid node and the body force) and the reason its ends cannot be corrected, if any. */
function innerLoads(
  part: BeamNodes,
  row: readonly number[],
  geometry: { readonly low: number; readonly body: Vec3 | null },
  model: BeamLoadModel,
): { readonly loads: InnerLoads; readonly unreliable: string | null } {
  const mid = row.length === 4 ? row[2] : undefined;
  const at = mid === undefined ? undefined : part.at.get(mid);
  const nodal = mid === undefined ? undefined : model.nodal.get(mid);
  const body = geometry.body === null ? ([0, 0, 0] as const) : components(part, geometry.body);
  const points =
    mid === undefined || at === undefined || nodal === undefined
      ? []
      : [
          {
            a: Math.abs(dot3(sub3(at, part.start), part.axis) - geometry.low),
            force: components(part, nodal.force),
            moment: components(part, nodal.moment),
          },
        ];
  const held = mid !== undefined && model.held.has(mid) ? `mid node ${mid} is held by a support: its reaction is not a known load` : null;
  return { loads: { body, points }, unreliable: held ?? model.unreliable };
}

function partForces(
  part: BeamNodes,
  block: FeMeshArtifact['blocks'][number],
  means: ReadonlyMap<number, readonly number[]>,
  model: { readonly load: BeamLoadModel; readonly ctx: DeckContext },
): BeamElementForces[] | string {
  const type = block.type === 'B31' ? 'B31' : 'B32';
  const rule = sectionRule(part.section, type);
  const area = rule === null ? 0 : rule.reduce((sum, point) => sum + point.weight, 0);
  const weight = bodyForcePerLength(model.ctx, part.entityId, area, model.load.gravity);
  const line = model.load.line.get(part.entityId);
  const [w, l]: [Vec3, Vec3] = [weight ?? [0, 0, 0], line ?? [0, 0, 0]];
  const body: Vec3 = [w[0] + l[0], w[1] + l[1], w[2] + l[2]];
  const out: BeamElementForces[] = [];
  for (const row of block.elements) {
    const id = row[0];
    const [first, last] = [row[1], row.at(-1)];
    const a = first === undefined ? undefined : part.at.get(first);
    const b = last === undefined ? undefined : part.at.get(last);
    const mean = id === undefined ? undefined : means.get(id);
    if (
      id === undefined ||
      first === undefined ||
      last === undefined ||
      a === undefined ||
      b === undefined ||
      mean === undefined ||
      mean.length !== 6
    )
      return `an element has no stored section mean (the results were solved before section forces were stored): re-run fea_solve`;
    const [sa, sb] = [dot3(sub3(a, part.start), part.axis), dot3(sub3(b, part.start), part.axis)];
    const low = Math.min(sa, sb);
    const { loads, unreliable } = innerLoads(part, row, { low, body }, model.load);
    const ends = endsByStatics(
      mean as unknown as SectionComponents,
      Math.abs(sb - sa),
      unreliable === null ? loads : { body: [0, 0, 0], points: [] },
    );
    const [start, end] = sa <= sb ? [ends.low, ends.high] : [ends.high, ends.low];
    out.push({
      entityId: part.entityId,
      element: id,
      nodes: [first, last],
      start,
      end,
      ...(unreliable === null ? {} : { endsUnreliable: unreliable }),
    });
  }
  return out;
}

/**
 * Section forces and moments of every beam element of a solved static case, in the analysis force / length units.
 * @invariant read-only: from the verified results' stored element means and the document's own loads; conventions: N tension positive; V1 / V2 along the section 1 / 2 axes, T about the beam axis,
 *   M1 / M2 about the 1 / 2 axes, all as the +axis side acts on the -axis side (cantilever tip load P along +1: V1 = +P, M2 = +P (L - x))
 * @failure no beam part -> FEA_BEAM_FORCES_UNAVAILABLE; results without stored sections (modal / buckling, solved by an older llull) -> same; a pipe part is listed in `skipped`
 */
export function beamSectionForces(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  select: { readonly step: number; readonly loadCase: string },
  entityId: string | undefined,
): BeamForcesResult | Failure {
  const parts = beamNodesOf(doc, analysisId, mesh);
  if ('code' in parts) return unavailable(parts.message);
  const wanted = parts.filter((part) => entityId === undefined || part.entityId === entityId);
  if (wanted.length === 0)
    return unavailable(entityId === undefined ? 'the analysis has no beam part' : `'${entityId}' is not a beam part of the analysis`);
  const ctx = buildDeckContext(doc, analysisId, mesh);
  const stored = results.beamSections;
  if (ctx === null) return unavailable(`no analysis '${analysisId}'`);
  if (stored === undefined)
    return unavailable(
      'the results hold no beam sections (a modal / buckling case, or solved before section forces were stored): re-run fea_solve',
    );
  const load = beamLoadModel(ctx, select.loadCase);
  if ('code' in load) return unavailable(load.message);
  const step = stored.steps.find((candidate) => candidate.step === select.step);
  const elements: BeamElementForces[] = [];
  const skipped = stored.skipped.filter((entry) => wanted.some((part) => part.entityId === entry.entityId));
  for (const part of wanted) {
    const block = mesh.blocks.find(
      (candidate) => candidate.entityId === part.entityId && (candidate.type === 'B31' || candidate.type === 'B32'),
    );
    if (block === undefined || skipped.some((entry) => entry.entityId === part.entityId)) continue;
    const means = new Map(
      (step?.elements ?? []).filter((entry) => entry.entityId === part.entityId).map((entry) => [entry.element, entry.mean]),
    );
    const found = partForces(part, block, means, { load, ctx });
    if (typeof found === 'string') skipped.push({ entityId: part.entityId, reason: found });
    else appendAll(elements, found);
  }
  if (elements.length === 0)
    return unavailable(`no section forces: ${skipped.map((entry) => `'${entry.entityId}': ${entry.reason}`).join('; ')}`);
  return { elements, skipped, frames: wanted.map((part) => ({ entityId: part.entityId, axis: part.axis, axis1: part.u, axis2: part.v })) };
}
