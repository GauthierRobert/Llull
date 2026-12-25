/** check_analysis: read-only readiness / post-solve check of an analysis (05 AF-20, codes §7.1). */

import type { AnalysisCase } from '@core/model/analysis';
import { is3D, type CadDocument } from '@core/model/types';
import { densityPlausibilityWarning } from '@core/geometry/resolveDensity';
import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { elasticConstants, isElasticRefusal, propertyTemperatureK } from '../decks/elastic';
import { caseOf } from '../shared/access';
import { feRemediation, refuseFe } from '../shared/feCodes';
import { analysisIdSchema } from '../shared/schemas';
import { lostTargets, lostTargetText } from '../shared/followParts';
import { trustedRecord, type Trust } from '../shared/trust';
import { analysisInputHash } from '../hash/inputHash';
import { checkNonlinearItems } from '../nonlinear/check';
import { checkCreepItems } from '../creep/check';
import { checkAmItems } from '../process/check';
import { toMetres } from '@core/model/units';
import { analysisLengthMetres } from '../shared/defaults';
import { marginItems } from '../margins/checkItems';
import { structureItems } from './checkStructure';
import { flightLoadItems } from '../flightLoads/checkItems';
import { checkThermalItems } from '../thermal/check';
import { checkThermomechItems } from '../thermomech/check';

export interface CheckItem {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly ids: readonly string[];
  readonly message: string;
  readonly remediation: string;
  readonly path?: string;
}

const item = (code: string, severity: CheckItem['severity'], message: string, ids: readonly string[], path?: string): CheckItem => ({
  code,
  severity,
  ids,
  message,
  remediation: feRemediation(code),
  ...(path !== undefined ? { path } : {}),
});

function partItems(doc: CadDocument, analysis: AnalysisCase): CheckItem[] {
  const parts = Object.keys(analysis.parts);
  if (parts.length === 0) return [item('FEA_PART_INVALID', 'error', 'the analysis has no part', [analysis.id])];
  const structural =
    analysis.type === 'static' ||
    analysis.type === 'nonlinear_static' ||
    analysis.type === 'creep' ||
    analysis.type === 'am_build_distortion' ||
    analysis.type === 'thermo_static' ||
    analysis.type === 'coupled_temperature_displacement';
  const items: CheckItem[] = [];
  for (const entityId of parts) {
    const entity = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId] : undefined;
    if (entity === undefined || !is3D(entity)) {
      items.push(item('FEA_PART_INVALID', 'error', `part '${entityId}' is not an existing 3D solid`, [entityId]));
      continue;
    }
    const materialId = entity.materialId;
    const material = materialId !== undefined && Object.hasOwn(doc.materials, materialId) ? doc.materials[materialId] : undefined;
    if (material === undefined) {
      items.push(item('FEA_MATERIAL_MISSING', 'error', `part '${entityId}' has no material`, [entityId]));
      continue;
    }
    const densityWarning = densityPlausibilityWarning(doc, material.density, material.densityUnit !== undefined);
    if (densityWarning !== null)
      items.push(item('FEA_DENSITY_IMPLAUSIBLE', 'warning', `material '${materialId}': ${densityWarning}`, [entityId, materialId ?? '']));
    if (structural) {
      const elastic = elasticConstants(material, materialId ?? '', propertyTemperatureK(analysis));
      if (isElasticRefusal(elastic)) items.push(item(elastic.code, 'error', elastic.message, [entityId, materialId ?? '']));
      else if (elastic.unverifiedReasons.length > 0)
        items.push(
          item('FEA_MATERIAL_UNVERIFIED', 'warning', `material '${materialId}': ${elastic.unverifiedReasons.join('; ')}`, [
            entityId,
            materialId ?? '',
          ]),
        );
    }
  }
  return items;
}

function setupItems(analysis: AnalysisCase): CheckItem[] {
  const items: CheckItem[] = [];
  const structural =
    analysis.type === 'static' ||
    analysis.type === 'nonlinear_static' ||
    analysis.type === 'creep' ||
    analysis.type === 'am_build_distortion' ||
    analysis.type === 'thermo_static' ||
    analysis.type === 'coupled_temperature_displacement';
  if (structural && analysis.constraintOrder.length === 0)
    items.push(item('FEA_NO_CONSTRAINTS', 'error', 'no constraint: the model is free to move (singular stiffness)', [analysis.id]));
  const prescribed = Object.values(analysis.constraints).some((c) => Object.values(c.dofs ?? {}).some((value) => value !== 0));
  if (analysis.type === 'static' && analysis.loadOrder.length === 0 && !prescribed)
    items.push(item('FEA_NO_LOADS', 'warning', 'no load and no prescribed displacement: the solution is zero', [analysis.id]));
  for (const id of analysis.loadOrder) {
    const load = analysis.loads[id];
    if (load?.kind === 'force' && load.target !== undefined && (load.target.facesNear?.length ?? 0) === 0)
      items.push(
        item('FEA_POINT_LOAD_SINGULAR', 'warning', `force '${id}' (${load.name}) acts on edges / points: stress near it is singular`, [id]),
      );
    const rotates = analysis.type === 'buckling' || (analysis.type === 'nonlinear_static' && analysis.nonlinear?.nlgeom === true);
    if (load?.kind === 'force' && load.referencePoint !== undefined && rotates)
      items.push(
        item(
          'FEA_REMOTE_LOAD_FIXED_ARM',
          'warning',
          `force '${id}' (${load.name}) acts at a referencePoint as fixed nodal forces: ${analysis.type === 'buckling' ? 'the buckling analysis misses the load stiffness of the offset' : 'under NLGEOM its lever arm does not turn with the structure'}`,
          [id],
        ),
      );
  }
  return items;
}

function artifactItems(doc: CadDocument, analysis: AnalysisCase, trust: Trust): CheckItem[] {
  const id = analysis.id;
  const mesh = analysis.meshSummary;
  if (mesh === undefined) return [item('FEA_MESH_MISSING', 'error', `analysis '${id}' is not meshed`, [id])];
  if (trust.state === 'untrusted')
    return [item('FEA_SUMMARY_MISMATCH', 'error', trust.problem?.message ?? 'a recorded summary differs from its artifact', [id])];
  if (mesh.verified !== false && mesh.inputHash !== analysisInputHash(doc, id, 'mesh'))
    return [item('FEA_MESH_STALE', 'error', 'the recorded mesh was built for other inputs', [id])];
  const items: CheckItem[] = [];
  if (trust.mesh === null)
    items.push(
      item(
        'FEA_MESH_MISSING',
        'error',
        `mesh artifact ${mesh.meshHash} is not available or not verified on this machine: ${trust.problem?.message ?? ''}`,
        [id],
      ),
    );
  else if (trust.mesh.quality.inverted > 0)
    items.push(item('FEA_MESH_INVERTED', 'error', `${trust.mesh.quality.inverted} inverted element(s) (scaled Jacobian <= 0)`, [id]));
  const faceted = trust.meshArtifact?.facetedParts ?? [];
  if (faceted.length > 0)
    items.push(
      item(
        'FEA_FACETED_GEOMETRY',
        'warning',
        `${faceted.join(', ')} meshed from a faceted tessellation (no exact B-rep): curved faces are polygons, so stresses at curved features are off by several % (either sign)`,
        [id, ...faceted],
      ),
    );
  const results = analysis.results;
  if (results === undefined) return [...items, item('FEA_RESULTS_MISSING', 'error', 'no recorded results', [id])];
  if (results.verified !== false && results.inputHash !== analysisInputHash(doc, id, 'full'))
    return [...items, item('FEA_RESULTS_STALE', 'error', 'the recorded results were computed for other inputs', [id])];
  if (trust.results === null)
    items.push(
      item(
        'FEA_RESULTS_MISSING',
        'error',
        `results artifact ${results.resultsHash} is not available or not verified on this machine: ${trust.problem?.message ?? ''}`,
        [id],
      ),
    );
  else if (trust.resultsArtifact?.binding === 'imported-unbound')
    items.push(
      item(
        'FEA_RESULTS_UNBOUND',
        'warning',
        'the recorded results were imported from a file without an llull input-hash marker: only node ids tie them to this set-up',
        [id],
      ),
    );
  return items;
}

/**
 * @invariant read-only; recorded summaries are re-verified against the artifact store (a differing one is FEA_SUMMARY_MISMATCH, an unavailable
 *   artifact or a missing store is FEA_MESH_MISSING / FEA_RESULTS_MISSING); data { status: pass | warn | fail, state, items [{ code, severity, ids, path?, message, remediation }], reviewRequired: true };
 *   thermal and thermo-mechanical items come from the discipline checks
 * @invariant kernel-optional: with an exact kernel the named faces of the conditions are looked up (FEA_TARGET_FACE_LOST)
 * @failure unknown analysis -> FEA_ANALYSIS_NOT_FOUND
 */
export const checkAnalysis = defineCommand({
  name: 'check_analysis',
  description:
    'Check a finite-element analysis end to end and return data { status: pass | warn | fail, state, items [{ code, severity: error | warning, ' +
    'ids, message, remediation }], reviewRequired: true }: parts exist and are solids with a material, elastic E / nu (static, thermo_static, coupled) or ' +
    'thermal properties (heat), supports (static needs at least one: FEA_NO_CONSTRAINTS), loads, conditions on faces that no longer exist (FEA_TARGET_FACE_LOST), thermal / thermo-mechanical set-up, mesh ' +
    'recorded and not stale or inverted, results recorded and not stale, and every recorded summary matching its artifact in the artifact ' +
    'store (a differing one is FEA_SUMMARY_MISMATCH, state untrusted; no store or artifact is FEA_MESH_MISSING / FEA_RESULTS_MISSING, state ' +
    'missing). Run it before fea_mesh / fea_solve (readiness) and after the solve. ' +
    'Modal / buckling: supports, rigid-body modes, buckling-factor guards; any structural case: supports that remove all six rigid-body motions (FEA_UNDERCONSTRAINED) and through-thickness mesh adequacy (FEA_MESH_INADEQUATE error, FEA_MESH_MARGINAL warning); solved static / thermo_static cases with allowables: the margin rows (FEA_MS_NEGATIVE, FEA_MARGINAL_BAND_UNSET, FEA_DISPOSITION_PENDING, FEA_DISPOSITION_FOREIGN_DOCUMENT / FEA_DISPOSITION_UNBOUND for a recorded disposition signed for another document or recording no document uid). ' +
    'Flight loads (14 FLL): FLL_RELIEF_RESIDUAL (a free-body case whose loads are not balanced: the 3-2-1 supports would take more than 1e-4 of the applied load), FLL_RUN_STALE (the design changed after export_flight_loads), FLL_INERTIAL_UNSUPPORTED, and after the solve FLL_RELIEF_REACTION (error: the solved 3-2-1 reactions above 1e-3 of the gross load, the moment net of the centroid-lumping moment of the rotation terms). ' +
    "Printed parts (14 FLL-M3): FLL_PRINT_SKIN_MISMATCH (warning: a measured shear / Poisson coupon whose skin fraction differs by more than 0.01 from the part's skin fraction now, recomputed from the current geometry, so a resize after set_print_idealization is caught; the deck carries the same '** REVIEW REQUIRED' line). " +
    'It is not a certification: reviewRequired is always true and a qualified person must review the model, mesh and results.',
  annotations: { readOnly: true, kernelOptional: true },
  params: z.object({
    analysisId: analysisIdSchema,
    acceptInadequateMesh: z
      .boolean()
      .optional()
      .describe(
        'Default false: on an inadequate mesh the margin rows are not assessed, so no FEA_MS_* margin item is listed (FEA_MESH_INADEQUATE is the error). true: the margin items are computed on the numeric rows anyway (the FEA_MESH_INADEQUATE error stays); only on the explicit decision of the engineer.',
      ),
  }),
  run: (doc, { analysisId, acceptInadequateMesh }, ctx): CommandResult => {
    const analysis = caseOf(doc, analysisId);
    if (analysis === undefined)
      return refuseFe(doc, 'check_analysis', 'FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, [analysisId]);
    const port = ctx?.feaArtifacts ?? null;
    const trust = trustedRecord(doc, analysis, port);
    const disciplines: readonly CheckItem[] =
      analysis.type === 'heat_steady' || analysis.type === 'heat_transient'
        ? checkThermalItems(doc, analysisId, trust.results)
        : analysis.type === 'thermo_static' || analysis.type === 'coupled_temperature_displacement'
          ? checkThermomechItems(doc, analysisId, port)
          : analysis.type === 'creep'
            ? checkCreepItems(doc, analysis)
            : analysis.type === 'am_build_distortion'
              ? checkAmItems(
                  analysis,
                  trust.meshArtifact,
                  trust.resultsArtifact,
                  toMetres(doc, 1) / analysisLengthMetres(analysis.unitSystem),
                )
              : checkNonlinearItems(doc, analysis);
    const items: CheckItem[] = [
      ...partItems(doc, analysis),
      ...setupItems(analysis),
      ...lostTargets(doc, analysis, ctx?.kernel ?? null).map((lost) =>
        item('FEA_TARGET_FACE_LOST', 'error', lostTargetText(lost), [lost.id, lost.entityId]),
      ),
      ...disciplines,
      ...structureItems(doc, analysis, trust),
      ...flightLoadItems(doc, analysis, ctx, trust.state === 'solved' ? trust : null),
      ...(trust.state === 'solved' && (analysis.type === 'static' || analysis.type === 'thermo_static')
        ? marginItems(doc, analysisId, ctx, acceptInadequateMesh === true)
        : []),
      ...artifactItems(doc, analysis, trust),
    ];
    const errors = items.filter((entry) => entry.severity === 'error').length;
    const warnings = items.length - errors;
    const status = errors > 0 ? 'fail' : warnings > 0 ? 'warn' : 'pass';
    return report(
      doc,
      `check_analysis: '${analysisId}' ${status} — ${errors} error(s), ${warnings} warning(s)${items.length > 0 ? `: ${[...new Set(items.map((entry) => entry.code))].join(', ')}` : ''}; reviewRequired.`,
      { analysisId, status, state: trust.state, items, reviewRequired: true },
    );
  },
});
