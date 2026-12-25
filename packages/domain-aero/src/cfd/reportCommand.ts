/** cfd_report: the recorded result of a case with its trust (re-verified against the result store) and staleness (read-only). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { CfdResultArtifact } from '@core/model/cfdResult';
import { canonicalJson } from '@lib/canonicalJson';
import { significantNumber } from '@lib/compactNumber';
import { roundDeep } from '@lib/significant';
import { caseOf, cfdSlice } from './caseDoc';
import { CFD_REMEDIATION, refuseCfd } from './codes';
import { gridTrust } from './gridTrust';
import { resultStaleness } from './staleness';
import { cfdSummary } from './summary';
import type { CfdCase, CfdResultSummary } from './types';

const SECTIONS = ['forces', 'peaks', 'convergence', 'probes', 'provenance'] as const;
type Section = (typeof SECTIONS)[number];

interface Warning {
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
}

const warning = (code: string, message: string): Warning => ({ code, message, remediation: CFD_REMEDIATION[code] ?? '' });

/** Why the recorded summary cannot be re-verified against its stored bundle, or null when it equals the recomputed one. */
function bundleProblem(cfdCase: CfdCase, recorded: CfdResultSummary, artifact: CfdResultArtifact | null): Warning | null {
  if (recorded.verified === false) return warning('CFD_RESULT_MISSING', 'the summary was recorded without its bundle on this machine');
  if (artifact === null) return warning('CFD_RESULT_MISSING', `bundle ${recorded.resultsHash.slice(0, 12)} is not in the result store`);
  return canonicalJson(cfdSummary(cfdCase, artifact, recorded.resultsHash)) === canonicalJson(recorded)
    ? null
    : warning('CFD_RESULT_HASH_MISMATCH', 'the recorded summary differs from the one recomputed from the bundle');
}

/**
 * @affects none; data = { caseId, resultsHash, stale, staleReasons, study?: { stale, staleReasons } (the grid study against the case and flow surface now), verified, bundleVerified, trusted, converged, gridCheck, solver, forces?, peaks?, convergence?,
 *   probes?, provenance?, warnings[], reviewRequired }
 * @invariant `bundleVerified` = the recorded summary equals the one recomputed from the stored bundle; `trusted` also needs forces that settled in time
 *   (`converged`) and a grid that resolves them (`gridCheck`, gridTrust.ts); `reviewRequired` until a grid study bounds the error; a stale result is reported with the warning CFD_RESULT_STALE, never hidden
 * @failure unknown case -> CFD_CASE_NOT_FOUND; no recorded result -> CFD_NO_RESULT
 * @invariant kernel-optional: result staleness re-prepares the case through the kernel when present
 */
export const cfdReport = defineCommand({
  name: 'cfd_report',
  description:
    'Read-only report of the recorded flow result of a case: forces and coefficients (Cd, Cl, Cs, Cm, CdA), per-body forces, pressure and ' +
    'speed peaks with positions, convergence (steps, averaging, drag history), probe values and provenance (solver, device, precision, wall ' +
    'time, what is not modelled, named defaults). `stale: true` with the warning CFD_RESULT_STALE when the case or the geometry changed since the ' +
    'solve; `converged` only says the forces settled in time on that grid; `gridCheck` says whether the grid resolves them (a grid study with a fine-grid GCI of 5 % or less, else at least 32 cells per reference length; warnings CFD_GRID_COARSE / CFD_GRID_NOT_CONVERGED). `trusted: false` when the summary cannot be re-verified against the stored bundle on this machine (`bundleVerified: false`), the run did not converge, or the grid does not resolve the forces. `study: { stale, staleReasons }` says whether the grid study of the case (record_cfd_grid_study) still matches the case and flow surface. `include` picks the ' +
    'sections (default all). Refused with CFD_NO_RESULT before any cfd_solve.',
  annotations: { kernelOptional: true, readOnly: true, idempotent: true },
  params: z.object({
    caseId: z.string().describe('Id of the case.'),
    include: z.array(z.enum(SECTIONS)).optional().describe('Sections to include (default every one).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const cfdCase = caseOf(doc, params.caseId);
    if (cfdCase === undefined)
      return refuseCfd(doc, 'cfd_report', 'CFD_CASE_NOT_FOUND', `no case '${params.caseId}'`, [params.caseId], ['caseId']);
    const recorded = cfdSlice(doc).results[params.caseId];
    if (recorded === undefined)
      return refuseCfd(doc, 'cfd_report', 'CFD_NO_RESULT', `case '${params.caseId}' has no recorded result`, [params.caseId], ['caseId']);
    const include = new Set<Section>(params.include ?? SECTIONS);
    const staleness = resultStaleness(doc, cfdCase, recorded, ctx?.kernel ?? null);
    const warnings: Warning[] = [];
    if (staleness.stale) warnings.push(warning('CFD_RESULT_STALE', staleness.reasons.join('; ')));
    const artifact: CfdResultArtifact | null = ctx?.cfdResults?.get(recorded.resultsHash) ?? null;
    const bundle = bundleProblem(cfdCase, recorded, artifact);
    if (bundle !== null) warnings.push(bundle);
    const bundleVerified = bundle === null;
    const { forces } = recorded;
    const study = cfdSlice(doc).studies?.[params.caseId];
    const studyStaleness = study === undefined ? null : resultStaleness(doc, cfdCase, study, ctx?.kernel ?? null);
    const grid = gridTrust(cfdCase, recorded, studyStaleness?.stale === false ? study : undefined);
    if (grid.problem !== undefined) warnings.push(warning(grid.problem.code, grid.problem.message));
    const { problem: _reported, ...gridCheck } = grid;
    const trusted = bundleVerified && recorded.converged && grid.resolved;
    const data = {
      caseId: params.caseId,
      resultsHash: recorded.resultsHash,
      stale: staleness.stale,
      staleReasons: staleness.reasons,
      verified: recorded.verified,
      bundleVerified,
      trusted,
      converged: recorded.converged,
      gridCheck,
      solver: recorded.solver,
      ...(include.has('forces') ? { forces, perBody: recorded.perBody } : {}),
      ...(include.has('peaks') ? { peaks: recorded.peaks } : {}),
      ...(include.has('convergence')
        ? {
            convergence: {
              converged: recorded.converged,
              steps: recorded.provenance.steps,
              averagedSteps: artifact?.averagedSteps ?? null,
              history: artifact?.history ?? [],
              warnings: artifact?.warnings ?? [],
            },
          }
        : {}),
      ...(include.has('probes') ? { probes: artifact?.probes ?? [] } : {}),
      ...(include.has('provenance') ? { provenance: recorded.provenance, grid: recorded.grid } : {}),
      ...(studyStaleness === null ? {} : { study: { stale: studyStaleness.stale, staleReasons: studyStaleness.reasons } }),
      warnings,
      reviewRequired: !(trusted && grid.basis === 'grid_study'),
    };
    const flags = [
      ...(recorded.converged ? [] : ['not converged']),
      ...(staleness.stale ? ['STALE'] : []),
      ...(grid.resolved
        ? []
        : [`grid does not resolve the forces: ${significantNumber(grid.cellsPerReferenceLength, 3)} cells per reference length`]),
      ...(bundleVerified ? [] : ['unverified']),
    ];
    const summary =
      `cfd_report ${params.caseId}: Cd ${significantNumber(forces.cd, 5)}, Cl ${significantNumber(forces.cl, 5)}, Cs ${significantNumber(forces.cs, 5)}, ` +
      `CdA ${significantNumber(forces.cdAM2, 5)} m² (${recorded.solver}, ${recorded.provenance.device.name}, ${recorded.provenance.steps} steps)` +
      (flags.length > 0 ? ` [${flags.join(', ')}]` : '') +
      '.';
    return report(doc, summary, roundDeep(data, 10));
  },
});
