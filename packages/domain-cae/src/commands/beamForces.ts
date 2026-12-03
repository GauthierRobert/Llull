/** fea_beam_forces: section forces and moments (N, V1, V2, T, M1, M2) of the beam elements of a solved static analysis. */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { significantNumber } from '@lib/compactNumber';
import { lengthUnitName } from '../decks/units';
import { loadCasesOf } from '../decks/context';
import { selectStep } from '../results/plotSetup';
import { SECTION_COMPONENTS, beamSectionForces, type BeamElementForces } from '../beam/sectionForces';
import { caseOf } from '../shared/access';
import { refuseFe } from '../shared/feCodes';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';

const NAME = 'fea_beam_forces';
const MAX_ROWS = 2000;
const DEFAULT_LIMIT = 200;

/** Largest absolute value of each component over the element ends, with the element it is at. */
function extremes(elements: readonly BeamElementForces[]): { readonly name: string; readonly value: number; readonly element: number }[] {
  return SECTION_COMPONENTS.map((name, index) => {
    const rows = elements.flatMap((entry) => [
      { element: entry.element, value: entry.start[index] as number },
      { element: entry.element, value: entry.end[index] as number },
    ]);
    const peak = rows.reduce((best, row) => (Math.abs(row.value) > Math.abs(best.value) ? row : best), { element: 0, value: 0 });
    return { name, ...peak };
  });
}

/**
 * @invariant read-only; from the verified results artifact (trustedRecord); values are the integral of the CalculiX 3D-expansion stresses over the section (beam/sectionMeans) with end values by statics (beam/forceEnds)
 * @failure unknown analysis -> FEA_ANALYSIS_NOT_FOUND; no verified results / load case -> FEA_RESULTS_MISSING; no beam part, results without stored beam sections (modal, buckling, solved by an older llull)
 *   or only pipe parts -> FEA_BEAM_FORCES_UNAVAILABLE
 */
export const feaBeamForces = defineCommand({
  name: NAME,
  description:
    'Read the SECTION FORCES AND MOMENTS of the beam parts (set_part_idealization beam) of a SOLVED static analysis: per beam element and per end, ' +
    'N axial force (tension +), V1 and V2 shear forces along the section 1 and 2 axes, T torque about the beam axis, M1 and M2 bending moments about the section 1 and 2 axes. ' +
    'Sign: the force / moment the material on the +axis side of the section (the end of the part) exerts on the other side, about the section centroid ' +
    '(a cantilever fixed at x = 0 with tip load P along the 1-axis: V1 = +P, M2 = +P (L - x), M1 = 0). ' +
    'Returns data { loadCase, components, forceUnit, momentUnit, lengthUnit, frames [{ entityId, axis, axis1, axis2 }] (world unit vectors: use them to rotate to global axes), ' +
    'elements [{ entityId, element, nodes [a, b], start [N, V1, V2, T, M1, M2], end [..], endsUnreliable? }], extremes { N, V1, V2, T, M1, M2: { value, element } }, skipped }. ' +
    'Units follow the analysis unitSystem (N-mm-t-s: N and N*mm). Accuracy (measured against closed forms on CalculiX 2.21): the element mean of every component to 6 digits for a uniform member; ' +
    "the end values follow by statics from that mean and the case's own known loads INSIDE the element: a point force or moment on a quadratic element's mid node (the force jumps there), the gravity / inertial " +
    'body force (rho A g on every element) and per-length loads (a distributed load on every element of the part, although the deck lumps it on the nodes), so V, M are exact at the ends and N, V1, V2, T jump at a loaded mid node. ' +
    'An element whose mid node is held by a support (an unknown reaction), or a case with centrifugal / angular inertial terms, carries `endsUnreliable` (the end values are then the mean with the slope): ' +
    'put supports and point loads on element end nodes (a mesh size that makes them nodes), or mesh finer. A point load or support still disturbs the next element (St Venant, about one section depth). ' +
    'Rect and circ sections only: a pipe part is listed in `skipped` (CalculiX 2.21 writes no usable section stresses for it), as is any part solved before this version stored the sections (re-run fea_solve). ' +
    'At a joint every part carries its own end values: the end moments of the parts meeting there balance the external moment in global axes. Requires fea_mesh and fea_solve on this machine.',
  annotations: { readOnly: true },
  params: z.object({
    analysisId: analysisIdSchema,
    loadCase: z.string().optional().describe('Load case name. Default: the first load case.'),
    entityId: z.string().optional().describe('Only this beam part (entity id). Default: every beam part of the analysis.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_ROWS)
      .optional()
      .describe('Most elements returned (in part and mesh order; extremes always cover all). Default 200, max 2000.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { analysisId } = params;
    const analysis = caseOf(doc, analysisId);
    if (analysis === undefined) return refuseFe(doc, NAME, 'FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId]);
    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    const { meshArtifact: mesh, resultsArtifact: results } = trust;
    if (mesh === null || results === null)
      return refuseFe(
        doc,
        NAME,
        'FEA_RESULTS_MISSING',
        `analysis '${analysisId}' has no verified results (state ${trust.state}${trust.problem === null ? '' : `: ${trust.problem.message}`})`,
        [analysisId],
      );
    const selected = selectStep(analysis, results, params.loadCase, undefined);
    if (typeof selected === 'string') return refuseFe(doc, NAME, 'FEA_RESULTS_MISSING', selected, [analysisId]);
    const loadCase = params.loadCase === undefined ? loadCasesOf(analysis)[0]?.name : params.loadCase;
    if (loadCase === undefined)
      return refuseFe(doc, NAME, 'FEA_RESULTS_MISSING', `analysis '${analysisId}' has no load case`, [analysisId]);
    const found = beamSectionForces(doc, analysisId, mesh, results, { step: selected.step.step, loadCase }, params.entityId);
    if ('code' in found) return refuseFe(doc, NAME, found.code, found.message, [analysisId]);
    const lengthUnit = lengthUnitName(analysis.unitSystem);
    const forceUnit = analysis.unitSystem === 'lbf-in-slinch-s' ? 'lbf' : 'N';
    const limit = params.limit === undefined ? DEFAULT_LIMIT : params.limit;
    const peak = extremes(found.elements);
    const unreliable = found.elements.filter((entry) => entry.endsUnreliable !== undefined).length;
    const shown = found.elements.slice(0, limit);
    return report(
      doc,
      `fea_beam_forces: '${analysisId}' (${selected.label}): ${found.elements.length} beam element(s) of ${found.frames.length} part(s), peaks ${peak.map((entry) => `${entry.name} ${significantNumber(entry.value, 6)}`).join(', ')} (${forceUnit}, ${forceUnit}*${lengthUnit}); ${shown.length} returned.${unreliable > 0 ? ` ${unreliable} element(s) have endsUnreliable (mid node held by a support, or rotation terms): their end values are the mean with the slope.` : ''}${found.skipped.length > 0 ? ` Skipped: ${found.skipped.map((entry) => `'${entry.entityId}' (${entry.reason})`).join('; ')}.` : ''}`,
      {
        analysisId,
        loadCase: selected.label,
        components: SECTION_COMPONENTS,
        forceUnit,
        momentUnit: `${forceUnit}*${lengthUnit}`,
        lengthUnit,
        frames: found.frames,
        elements: shown,
        extremes: Object.fromEntries(peak.map((entry) => [entry.name, { value: entry.value, element: entry.element }])),
        skipped: found.skipped,
        unreliableElements: unreliable,
      },
    );
  },
});
