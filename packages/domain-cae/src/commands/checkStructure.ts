/** check_analysis items of the structural lane (05 §7.1): supports, mesh adequacy, modal and buckling set-up and results. */

import type { AnalysisCase } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { buildDeckContext, loadCasesOf } from '../decks/context';
import { adequacyOf, meshAdequacy } from '../results/adequacy';
import { eigenReport } from '../results/eigenReport';
import { maxOverNodes, stepOfLoadCase, vonMises } from '../results/fields';
import { partRestraints } from '../results/restraint';
import { atSharpInnerCorner } from '../results/sharpCorner';
import { feRemediation } from '../shared/feCodes';
import type { Trust } from '../shared/trust';

export interface StructureItem {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly ids: readonly string[];
  readonly message: string;
  readonly remediation: string;
}

const item = (code: string, severity: StructureItem['severity'], message: string, ids: readonly string[]): StructureItem => ({
  code,
  severity,
  ids,
  message,
  remediation: feRemediation(code),
});

/** Modal / buckling set-up: supports, the reference load and what the solver ignores. */
function eigenSetupItems(analysis: AnalysisCase): StructureItem[] {
  const id = analysis.id;
  const items: StructureItem[] = [];
  if (analysis.type === 'modal') {
    if (analysis.constraintOrder.length === 0)
      items.push(
        item(
          'FEA_UNDERCONSTRAINED',
          'warning',
          'no support: the model is free-free, so its first six modes are rigid-body motions at about 0 Hz; the real modes come after them',
          [id],
        ),
      );
    if (analysis.loadOrder.length > 0)
      items.push(
        item('FEA_LOADS_IGNORED', 'warning', 'a modal analysis ignores loads (free vibration); only supports and mass matter', [id]),
      );
  }
  if (analysis.type === 'buckling') {
    if (analysis.constraintOrder.length === 0)
      items.push(item('FEA_NO_CONSTRAINTS', 'error', 'no support: a buckling analysis of a free model is singular', [id]));
    if (analysis.loadOrder.length === 0)
      items.push(item('FEA_NO_LOADS', 'error', 'no load: the buckling factor multiplies the applied reference load', [id]));
    const cases = [...new Set(analysis.loadOrder.flatMap((loadId) => analysis.loads[loadId]?.loadCase ?? []))].filter(
      (name) => name !== analysis.preloadLoadCase,
    );
    if (analysis.preloadLoadCase !== undefined && cases.length === 0)
      items.push(item('FEA_NO_LOADS', 'error', `no load case besides the preload '${analysis.preloadLoadCase}': nothing to scale`, [id]));
    if (cases.length > 1)
      items.push(
        item(
          'FEA_BUCKLING_LOAD_CASE_IGNORED',
          'warning',
          `only the first load case '${cases[0]}' is the buckling reference; ${cases.slice(1).join(', ')} ignored`,
          [id],
        ),
      );
  }
  return items;
}

/** Modal rigid-body modes and the guards on buckling factors, from the verified results artifact. */
function eigenResultItems(analysis: AnalysisCase, trust: Trust): StructureItem[] {
  if (trust.resultsArtifact === null) return [];
  const report = eigenReport(analysis, trust.resultsArtifact);
  const id = analysis.id;
  if (report === null) return [];
  if (report.kind === 'modal')
    return report.rigidBodyModes > 0
      ? [
          item('FEA_RIGID_BODY_MODES', 'warning', `${report.rigidBodyModes} mode(s) at about 0 Hz are rigid-body motions, not vibrations`, [
            id,
          ]),
        ]
      : [];
  const items: StructureItem[] = [];
  if (report.nearZeroFactors > 0)
    items.push(
      item(
        'FEA_BUCKLING_NEAR_ZERO',
        'error',
        `${report.nearZeroFactors} buckling factor(s) are numerically zero: the model is singular or the load does not act`,
        [id],
      ),
    );
  if (report.negativeFactors > 0)
    items.push(
      item(
        'FEA_BUCKLING_NEGATIVE_FACTOR',
        'warning',
        `${report.negativeFactors} negative buckling factor(s): the structure would buckle only if the reference load were reversed`,
        [id],
      ),
    );
  if (report.criticalFactor === null)
    items.push(item('FEA_BUCKLING_NO_POSITIVE', 'error', 'no positive buckling factor: the applied load does not buckle the model', [id]));
  else if (report.criticalFactor < 1)
    items.push(
      item(
        'FEA_BUCKLING_BELOW_APPLIED',
        'warning',
        `the lowest positive buckling factor is ${Number(report.criticalFactor.toPrecision(5))} < 1: the applied load exceeds the linear buckling load`,
        [id],
      ),
    );
  return items;
}

/**
 * Supports and mesh adequacy from the verified mesh artifact: FEA_UNDERCONSTRAINED when a part's supports remove fewer than six rigid-body
 * motions (skipped for a modal case without any support, which has its own item); FEA_MESH_INADEQUATE (error) / FEA_MESH_MARGINAL (warning)
 * from the through-thickness element layers of each part (recorded on the results when solved, else measured on the mesh).
 */
function meshItems(doc: CadDocument, analysis: AnalysisCase, trust: Trust): StructureItem[] {
  if (trust.meshArtifact === null) return [];
  const ctx = buildDeckContext(doc, analysis.id, trust.meshArtifact);
  if (ctx === null) return [];
  const items: StructureItem[] = [];
  const heat = analysis.type === 'heat_steady' || analysis.type === 'heat_transient';
  if (!heat && analysis.constraintOrder.length > 0)
    for (const part of partRestraints(ctx))
      if (part.rank < 6)
        items.push(
          item(
            'FEA_UNDERCONSTRAINED',
            'warning',
            `part(s) '${part.entityIds.join("', '")}': the supports remove ${part.rank} of 6 rigid-body motions (${part.restrainedDofs} restrained dofs): the stiffness matrix is singular unless other parts or springs hold it`,
            part.entityIds,
          ),
        );
  const adequacy =
    trust.resultsArtifact === null ? meshAdequacy(trust.meshArtifact) : adequacyOf(trust.resultsArtifact, trust.meshArtifact);
  for (const part of adequacy.parts)
    if (part.verdict !== 'adequate')
      items.push(
        item(
          part.verdict === 'inadequate' ? 'FEA_MESH_INADEQUATE' : 'FEA_MESH_MARGINAL',
          part.verdict === 'inadequate' ? 'error' : 'warning',
          `part '${part.entityId}': ${Number(part.elementsThrough.toFixed(2))} ${part.order} element layer(s) through its wall at the 5th percentile of ${part.samples} sampled boundary faces, ${Number(part.minimumLayers.toFixed(2))} at the thinnest spot (${part.required} needed); ` +
            (heat ? 'the temperature gradient across the wall is under-resolved' : 'bending is under-resolved') +
            (part.verdict === 'inadequate' && !heat ? '; compute_margins reports not_assessed rows for these results' : ''),
          [part.entityId],
        ),
      );
  return items;
}

/** `pinned` holds the three translations of every node of its faces: on a solid, which has no rotational dofs, that is a clamp. */
function supportItems(analysis: AnalysisCase): StructureItem[] {
  return analysis.constraintOrder.flatMap((id) => {
    const constraint = analysis.constraints[id];
    if (
      constraint?.kind !== 'pinned' ||
      constraint.target.facesNear?.[0] === undefined ||
      analysis.parts[constraint.target.entityId]?.kind !== 'solid'
    )
      return [];
    return [
      item(
        'FEA_PINNED_IS_FIXED',
        'warning',
        `support '${constraint.name}' is pinned on a face of a solid part: it cannot turn there, exactly as fixed`,
        [id],
      ),
    ];
  });
}

/** Load cases whose peak von Mises stress sits at a sharp inner corner of the mesh (static types only). */
function peakItems(analysis: AnalysisCase, trust: Trust): StructureItem[] {
  const { meshArtifact, resultsArtifact } = trust;
  if (meshArtifact === null || resultsArtifact === null || (analysis.type !== 'static' && analysis.type !== 'thermo_static')) return [];
  const names = loadCasesOf(analysis).flatMap(({ name }, index) => {
    const peak = maxOverNodes(stepOfLoadCase(resultsArtifact, index)?.fields['STRESS'], vonMises);
    return peak !== null && peak.value > 0 && atSharpInnerCorner(meshArtifact, peak.node) ? [name] : [];
  });
  if (names.length === 0) return [];
  return [
    item(
      'FEA_PEAK_AT_SHARP_CORNER',
      'warning',
      `the peak stress of ${names.join(', ')} sits at a sharp inner corner: it keeps rising as the mesh gets finer, so it is not a real value`,
      [analysis.id],
    ),
  ];
}

/**
 * @invariant empty for heat and thermo-mechanical types except the support / adequacy checks on a verified mesh; results items only from a
 *   verified results artifact
 */
export function structureItems(doc: CadDocument, analysis: AnalysisCase, trust: Trust): StructureItem[] {
  return [
    ...supportItems(analysis),
    ...eigenSetupItems(analysis),
    ...meshItems(doc, analysis, trust),
    ...eigenResultItems(analysis, trust),
    ...peakItems(analysis, trust),
  ];
}
