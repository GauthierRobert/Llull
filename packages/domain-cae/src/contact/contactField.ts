/** contact_field: the contact status / pressure / slip of the slave faces of a solved nonlinear_static case as a paintable surface (PHY-06 §7 UI overlay). */

import type { ContactPair } from '@core/model/contact';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { toMetres } from '@core/model/units';
import { bandLevels } from '@lib/isoBands';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';
import { isRefusal, nonlinearCase } from '../nonlinear/settings';
import { lengthUnitName, stressUnitName } from '../decks/units';
import { indexMesh } from '../thermal/meshGeometry';
import type { FieldFace, FieldVertex } from '../results/fieldFaces';
import { SURFACE_CORNER_BUDGET, surfacePayload } from '../results/surfacePayload';
import { NOT_APPROVED, refuseCnt } from './codes';
import { findPair } from './pairRules';
import { BLOCK, COMPONENTS, nodeContactState, slaveFaces, type NodeContact } from './reader';

const FIELDS = ['cstatus', 'cpress', 'cslip'] as const;
type ContactFieldName = (typeof FIELDS)[number];

/** Category values of cstatus, in legend order. */
const CATEGORIES = [
  { value: 0, label: 'open' },
  { value: 1, label: 'sticking' },
  { value: 2, label: 'sliding' },
  { value: 3, label: 'closed' },
] as const;

const STATE_VALUE: Readonly<Record<NodeContact['state'], number>> = { open: 0, sticking: 1, sliding: 2, closed: 3 };

type Step = FeResultsArtifact['steps'][number];

/** Result increment of analysis step `position` (0-based): the last stored one. */
const stepResult = (results: FeResultsArtifact, position: number): Step | undefined =>
  results.steps.filter((step) => step.step === position + 1).at(-1);

interface Painted {
  readonly faces: FieldFace[];
  readonly counts: Record<string, number>;
  readonly min: number;
  readonly max: number;
}

/** One FieldFace per slave face (values per corner; cstatus: the worst corner for the whole face), counts of EVERY face. */
function paint(
  mesh: FeMeshArtifact,
  step: Step,
  columns: readonly number[],
  field: ContactFieldName,
  pairs: readonly ContactPair[],
): Painted {
  const index = indexMesh(mesh);
  const block = step.fields[BLOCK];
  const faces: FieldFace[] = [];
  const counts: Record<string, number> = { open: 0, sticking: 0, sliding: 0, closed: 0 };
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const pair of pairs) {
    for (const corners of slaveFaces(index, mesh, pair)) {
      const states = corners.map((node) => ({ node, contact: nodeContactState(block?.values[String(node)], columns, pair.friction?.mu) }));
      const status = states.reduce((worst, state) => Math.max(worst, STATE_VALUE[state.contact.state]), 0);
      const label = CATEGORIES[status]?.label ?? 'open';
      counts[label] = (counts[label] ?? 0) + 1;
      const vertices = states.map(({ node, contact }): FieldVertex => {
        const p = index.coordinates.get(node) ?? [0, 0, 0];
        const v = field === 'cstatus' ? status : field === 'cpress' ? contact.pressure : contact.slip;
        min = Math.min(min, v);
        max = Math.max(max, v);
        return { u: p, p, v };
      });
      const [a, b, c] = vertices;
      if (a !== undefined && b !== undefined && c !== undefined)
        faces.push({ corners: [a, b, c], entityId: pair.slave.entityId, cap: false });
    }
  }
  return { faces, counts, min: faces.length === 0 ? 0 : min, max: faces.length === 0 ? 0 : max };
}

/**
 * @invariant read-only; values only from results re-verified against the artifact store (trustedRecord); cstatus is one value per slave face
 *   (the worst corner; node rule of reader.nodeContactState: open = CPRESS not > 0, sliding = |shear| >= 0.99 mu p, sticking below it, closed = pressed on a frictionless pair); pairs inactive in the step are skipped;
 *   cpress / cslip are nodal (CPRESS, |CSLIP1, CSLIP2|); slave faces only, undeformed positions in document units; reviewRequired
 * @failure unknown / non-nonlinear case -> FEA_ANALYSIS_NOT_FOUND / NLS_CASE_NOT_NONLINEAR; no pairs or unknown or step-inactive pair -> CNT_PAIR_NOT_FOUND;
 *   unknown step -> NLS_STEP_NOT_FOUND; stale / no results -> FEA_RESULTS_STALE / FEA_RESULTS_MISSING / FEA_SUMMARY_MISMATCH;
 *   no CONTACT block or no stored increment of the step -> CNT_CONTACT_RESULTS_MISSING (refusals, unchanged doc)
 */
export const contactField = defineCommand({
  name: 'contact_field',
  description:
    'Contact field of a solved nonlinear_static analysis painted on the slave faces, for the viewport overlay: field cstatus (categorical, open / sticking / ' +
    'sliding / closed on a frictionless pair, per slave face), cpress (contact pressure, analysis stress unit) or cslip (slip magnitude, analysis length unit), at the last increment of a step ' +
    '(default: the last step), of one pair or all (pairs inactive in the step are skipped). Returns data { field, unit, levels, min { value }, max { value }, categories (cstatus only), ' +
    'counts { open, sticking, sliding, closed } (faces, all of them), surface { positions, values, triangles, truncated } } in the shape of render_fea_results surface: flat xyz ' +
    'per triangle corner in DOCUMENT units (undeformed) with one value per corner. Read-only, reviewRequired. Use contact_report for the numbers.',
  annotations: { readOnly: true },
  params: z.object({
    analysisId: analysisIdSchema,
    field: z
      .enum(FIELDS)
      .describe(
        'cstatus (open / sticking / sliding / closed on a frictionless pair), cpress (contact pressure) or cslip (slip magnitude).',
      ),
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
    if (stepId === undefined)
      return fail('NLS_STEP_NOT_FOUND', `${params.step === undefined ? 'the case has no steps' : `no step '${params.step}'`}`, 'step');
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
    const active = (candidate: ContactPair): boolean => candidate.activeSteps === undefined || candidate.activeSteps.includes(stepId);
    if (pair !== undefined && !active(pair)) return fail('CNT_PAIR_NOT_FOUND', `pair '${pair.id}' is inactive in step '${stepId}'`, 'pair');
    const pairs =
      pair === undefined
        ? settings.pairOrder.map((id) => settings.pairs[id]).filter((entry): entry is ContactPair => entry !== undefined && active(entry))
        : [pair];
    if (pairs.length === 0) return fail('CNT_PAIR_NOT_FOUND', `no contact pair is active in step '${stepId}'`, 'step');
    const painted = paint(trust.meshArtifact, step, columns, params.field, pairs);
    const surface = surfacePayload(painted.faces, analysis.unitSystem, toMetres(doc, 1), SURFACE_CORNER_BUDGET);
    const categorical = params.field === 'cstatus';
    const unit = categorical ? '' : params.field === 'cpress' ? stressUnitName(analysis.unitSystem) : lengthUnitName(analysis.unitSystem);
    const levels = categorical ? [-0.5, 0.5, 1.5, 2.5, 3.5] : bandLevels(0, painted.max > 0 ? painted.max : 1, 12);
    return report(
      doc,
      `${command}: '${analysis.id}' ${params.field} on ${pairs.length} pair(s), step '${stepId}': ${painted.faces.length} slave face(s), open ${painted.counts['open']}, sticking ${painted.counts['sticking']}, sliding ${painted.counts['sliding']}, closed (frictionless) ${painted.counts['closed']}. ${NOT_APPROVED}`,
      {
        analysisId: analysis.id,
        field: params.field,
        unit,
        levels,
        min: { value: categorical ? 0 : painted.min },
        max: { value: categorical ? 3 : painted.max },
        categories: categorical ? CATEGORIES : null,
        counts: painted.counts,
        stepId,
        pairs: pairs.map((entry) => entry.id),
        resultSet: { label: `contact, step ${stepId}` },
        deformationScale: 0,
        surface,
        reviewRequired: true,
      },
    );
  },
});
