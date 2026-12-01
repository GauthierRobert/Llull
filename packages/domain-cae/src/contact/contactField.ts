/** contact_field: the contact status / pressure / slip of the slave faces of a solved nonlinear_static case as a paintable surface (PHY-06 §7 UI overlay). */

import type { AnalysisCase, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { toMetres } from '@core/model/units';
import { bandLevels } from '@lib/isoBands';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';
import { analysisLengthMetres } from '../shared/defaults';
import { isRefusal, nonlinearCase } from '../nonlinear/settings';
import { lengthUnitName, stressUnitName } from '../decks/units';
import { faceNodes, indexMesh } from '../thermal/meshGeometry';
import { pairTargetKey } from '../hash/targets';
import { SURFACE_CORNER_BUDGET } from '../results/surfacePayload';
import { NOT_APPROVED, refuseCnt } from './codes';
import { findPair } from './pairRules';
import { BLOCK, COMPONENTS, SLIDING_FRACTION } from './reader';

const FIELDS = ['cstatus', 'cpress', 'cslip'] as const;
type ContactFieldName = (typeof FIELDS)[number];

/** Category values of cstatus, in legend order. */
const CATEGORIES = [
  { value: 0, label: 'open' },
  { value: 1, label: 'sticking' },
  { value: 2, label: 'sliding' },
] as const;

type Step = FeResultsArtifact['steps'][number];

/** Result increment of analysis step `position` (0-based): the last stored one. */
const stepResult = (results: FeResultsArtifact, position: number): Step | undefined =>
  results.steps.filter((step) => step.step === position + 1).at(-1);

interface NodeState {
  readonly status: number;
  readonly pressure: number;
  readonly slip: number;
}

function nodeState(values: readonly number[] | undefined, columns: readonly number[], mu: number | undefined): NodeState {
  if (values === undefined) return { status: 0, pressure: 0, slip: 0 };
  const at = (column: number | undefined): number => (column === undefined ? 0 : (values[column] ?? 0));
  const [, slip1, slip2, press, shear1, shear2] = columns;
  const pressure = at(press);
  const slip = Math.hypot(at(slip1), at(slip2));
  if (!(pressure > 0)) return { status: 0, pressure: 0, slip };
  const shear = Math.hypot(at(shear1), at(shear2));
  return { status: mu !== undefined && shear >= SLIDING_FRACTION * mu * pressure ? 2 : 1, pressure, slip };
}

interface Painted {
  readonly positions: number[];
  readonly values: number[];
  readonly counts: Record<string, number>;
  readonly triangles: number;
  readonly truncated: boolean;
  readonly min: number;
  readonly max: number;
}

function paint(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  step: Step,
  columns: readonly number[],
  field: ContactFieldName,
  pairs: readonly string[],
  toDocument: number,
): Painted {
  const index = indexMesh(mesh);
  const block = step.fields[BLOCK];
  const positions: number[] = [];
  const values: number[] = [];
  const counts: Record<string, number> = { open: 0, sticking: 0, sliding: 0 };
  let triangles = 0;
  let truncated = false;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const pairId of pairs) {
    const pair = analysis.contact?.pairs[pairId];
    const key = pairTargetKey(pairId, 'S');
    for (const [elementId, label] of Object.hasOwn(mesh.faceSets, key) ? (mesh.faceSets[key] ?? []) : []) {
      const element = index.elements.get(elementId);
      const nodes = element === undefined ? null : faceNodes(element, label);
      const corners = nodes === null ? [] : nodes.slice(0, 3);
      const points = corners.map((node) => index.coordinates.get(node));
      if (corners.length < 3 || points.some((point) => point === undefined)) continue;
      if ((triangles + 1) * 3 > SURFACE_CORNER_BUDGET) {
        truncated = true;
        continue;
      }
      const states = corners.map((node) => nodeState(block?.values[String(node)], columns, pair?.friction?.mu));
      const status = states.reduce((worst, state) => Math.max(worst, state.status), 0);
      counts[CATEGORIES[status]?.label ?? 'open'] = (counts[CATEGORIES[status]?.label ?? 'open'] ?? 0) + 1;
      triangles += 1;
      states.forEach((state, k) => {
        const point = points[k] ?? [0, 0, 0];
        positions.push(point[0] * toDocument, point[1] * toDocument, point[2] * toDocument);
        const value = field === 'cstatus' ? status : field === 'cpress' ? state.pressure : state.slip;
        values.push(value);
        min = Math.min(min, value);
        max = Math.max(max, value);
      });
    }
  }
  return { positions, values, counts, triangles, truncated, min: triangles === 0 ? 0 : min, max: triangles === 0 ? 0 : max };
}

/**
 * @invariant read-only; values only from results re-verified against the artifact store (trustedRecord); cstatus is one value per slave face
 *   (the worst corner: sliding > sticking > open; closed = CPRESS > 0, sliding = |shear| >= 0.99 mu p, a frictionless closed node reads sticking);
 *   cpress / cslip are nodal (CPRESS, |CSLIP1, CSLIP2|); slave faces only, undeformed positions in document units; reviewRequired
 * @failure unknown / non-nonlinear case -> FEA_ANALYSIS_NOT_FOUND / NLS_CASE_NOT_NONLINEAR; no pairs or unknown pair -> CNT_PAIR_NOT_FOUND;
 *   unknown step -> NLS_STEP_NOT_FOUND; stale / no results -> FEA_RESULTS_STALE / FEA_RESULTS_MISSING / FEA_SUMMARY_MISMATCH;
 *   no CONTACT block or no stored increment of the step -> CNT_CONTACT_RESULTS_MISSING (refusals, unchanged doc)
 */
export const contactField = defineCommand({
  name: 'contact_field',
  description:
    'Contact field of a solved nonlinear_static analysis painted on the slave faces, for the viewport overlay: field cstatus (categorical, open / sticking / ' +
    'sliding per slave face), cpress (contact pressure, analysis stress unit) or cslip (slip magnitude, analysis length unit), at the last increment of a step ' +
    '(default: the last step), of one pair or all. Returns data { field, unit, levels, min { value }, max { value }, categories (cstatus only), ' +
    'counts { open, sticking, sliding } (faces), surface { positions, values, triangles, truncated } } in the shape of render_fea_results surface: flat xyz ' +
    'per triangle corner in DOCUMENT units (undeformed) with one value per corner. Read-only, reviewRequired. Use contact_report for the numbers.',
  annotations: { readOnly: true },
  params: z.object({
    analysisId: analysisIdSchema,
    field: z.enum(FIELDS).describe('cstatus (open / sticking / sliding), cpress (contact pressure) or cslip (slip magnitude).'),
    pair: z.string().optional().describe('Only this pair (id or unique name); absent = all pairs.'),
    step: z.string().optional().describe('Step id or unique name; absent = the last step of the case.'),
  }),
  run: (doc, params, ctx?: ExecutionContext): CommandResult => {
    const command = 'contact_field';
    const found = nonlinearCase(doc, command, params.analysisId);
    if (isRefusal(found)) return found;
    const { analysis } = found;
    const fail = (code: string, message: string, path: string): CommandResult =>
      refuseCnt(doc, command, code, message, [analysis.id], [path]);
    const settings = analysis.contact;
    if (settings === undefined || settings.pairOrder.length === 0)
      return fail('CNT_PAIR_NOT_FOUND', `analysis '${analysis.id}' has no contact pairs (add_contact_pair)`, 'analysisId');
    const pair = params.pair === undefined ? undefined : findPair(settings, params.pair);
    if (params.pair !== undefined && pair === undefined) return fail('CNT_PAIR_NOT_FOUND', `no contact pair '${params.pair}'`, 'pair');
    const stepOrder = analysis.nonlinear?.stepOrder ?? [];
    const stepId =
      params.step === undefined
        ? stepOrder.at(-1)
        : stepOrder.find((id) => id === params.step || analysis.nonlinear?.steps[id]?.name === params.step);
    if (stepId === undefined) return fail('NLS_STEP_NOT_FOUND', `no step '${params.step ?? ''}' (the case has no steps)`, 'step');
    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    if (trust.state !== 'solved' || trust.resultsArtifact === null || trust.meshArtifact === null) {
      const stale = trust.state === 'stale';
      return fail(
        stale ? 'FEA_RESULTS_STALE' : trust.state === 'untrusted' ? 'FEA_SUMMARY_MISMATCH' : 'FEA_RESULTS_MISSING',
        trust.problem?.message ??
          (stale ? 'the inputs changed after the solve: re-run fea_mesh and fea_solve' : 'no results yet: run fea_mesh and fea_solve'),
        'analysisId',
      );
    }
    const step = stepResult(trust.resultsArtifact, stepOrder.indexOf(stepId));
    const components = step?.fields[BLOCK]?.components ?? [];
    const columns = COMPONENTS.map((name) => components.indexOf(name));
    if (step === undefined || columns.some((column) => column < 0))
      return fail('CNT_CONTACT_RESULTS_MISSING', `step '${stepId}' has no stored ${BLOCK} block with ${COMPONENTS.join(', ')}`, 'step');
    const toDocument = analysisLengthMetres(analysis.unitSystem) / toMetres(doc, 1);
    const pairs = pair === undefined ? settings.pairOrder : [pair.id];
    const painted = paint(analysis, trust.meshArtifact, step, columns, params.field, pairs, toDocument);
    const categorical = params.field === 'cstatus';
    const unit = categorical ? '' : params.field === 'cpress' ? stressUnitName(analysis.unitSystem) : lengthUnitName(analysis.unitSystem);
    const levels = categorical ? [-0.5, 0.5, 1.5, 2.5] : bandLevels(0, painted.max > 0 ? painted.max : 1, 12);
    return report(
      doc,
      `${command}: '${analysis.id}' ${params.field} on ${pairs.length} pair(s), step '${stepId}': ${painted.triangles} slave face(s), open ${painted.counts['open']}, sticking ${painted.counts['sticking']}, sliding ${painted.counts['sliding']}. ${NOT_APPROVED}`,
      {
        analysisId: analysis.id,
        field: params.field,
        unit,
        levels,
        min: { value: categorical ? 0 : painted.min },
        max: { value: categorical ? 2 : painted.max },
        categories: categorical ? CATEGORIES : null,
        counts: painted.counts,
        stepId,
        pairs,
        resultSet: { label: `contact, step ${stepId}` },
        deformationScale: 0,
        surface: { positions: painted.positions, values: painted.values, triangles: painted.triangles, truncated: painted.truncated },
        reviewRequired: true,
      },
    );
  },
});
