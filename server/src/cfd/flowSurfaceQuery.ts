/**
 * `cfd_surface` transport (12 CFD TECHNICAL_SPEC M3b): the flow surface of the recorded result of a case (the `LLSG` file `cfd_solve` stored with
 * its result: triangles + Cp / speed per triangle), named by hash for the overlay and the desktop viewport. Read-only; no solver runs. The result
 * must be trusted and current exactly like a query's (`trustedFlowResult`, @aero): CFD_NO_RESULT, CFD_RESULT_MISSING, CFD_RESULT_HASH_MISMATCH,
 * CFD_RESULT_STALE. The document is never changed.
 */

import { defaultContext } from '@core/commands/context';
import { withFullResolution } from '@core/geometry/entityTriangles';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { cfdCaseOf, parseSurfaceFile, trustedFlowResult } from '@aero/index';
import { isRecord } from '@lib/isRecord';
import { feaFailure } from '../fea/feaCommon';
import { defaultMeshAssetStore } from '../meshAssets/store';
import type { NativeDeps } from '../native/fatigueField';
import { cfdFileStore, MAX_CFD_FILE_BYTES } from './fileStore';
import { flowFilePortOver } from './flowFilePort';
import { cfdResultPort } from './resultPort';

const TOOL = 'cfd_surface';

const fail = (code: string, message: string, ids: readonly string[]): FeaToolResult => ({
  ...feaFailure(TOOL, code, message, ids),
  data: { code },
});

/**
 * @failure caseId missing -> CFD_PARAM_INVALID; the trust / staleness refusals of a query; no surface file stored for the result (an older solve, or
 *   a surface above the 64 MiB cap) or a damaged one -> CFD_RESULT_MISSING; an undecodable file -> CFD_SOLVER_FAILED
 */
export function runCfdSurface(params: unknown, host: FeaHost, deps: NativeDeps): FeaToolResult {
  const caseId = isRecord(params) ? params['caseId'] : undefined;
  if (typeof caseId !== 'string' || caseId === '') return fail('CFD_PARAM_INVALID', `${TOOL}: caseId is required`, []);
  const raw = host.getDoc();
  const doc = withFullResolution(raw, cfdCaseOf(raw, caseId)?.entityIds ?? [], defaultMeshAssetStore());
  const trusted = trustedFlowResult(doc, caseId, cfdResultPort(deps.store), defaultContext().kernel);
  if ('ok' in trusted) return fail(trusted.code, `${TOOL}: ${trusted.message}`, trusted.ids);
  const { resultsHash } = trusted;
  const files = cfdFileStore(deps.store.directory);
  const sha256 = files.ownedBy(resultsHash, 'surface');
  // size by stat before any read or hash (the port): a file above the cap is refused unread
  const read = sha256 === null ? null : flowFilePortOver(deps.store.directory).get(sha256);
  if (read !== null && !read.ok && read.reason === 'too_large')
    return fail(
      'CFD_FILE_TOO_LARGE',
      `${TOOL}: the surface file of '${caseId}' is larger than this host serves (${MAX_CFD_FILE_BYTES} bytes)`,
      [caseId],
    );
  if (sha256 === null || read === null || !read.ok)
    return fail(
      'CFD_RESULT_MISSING',
      `${TOOL}: result ${resultsHash.slice(0, 12)} of '${caseId}' has no surface file in this machine's store (solved before surface files, or above the file cap): run cfd_solve`,
      [caseId, resultsHash],
    );
  const { bytes } = read;
  const surface = parseSurfaceFile(new Uint8Array(bytes));
  if (typeof surface === 'string') return fail('CFD_SOLVER_FAILED', `${TOOL}: ${surface}`, [caseId]);
  const fields = surface.fields.map((field) => ({ name: field.name, min: field.range?.min ?? null, max: field.range?.max ?? null }));
  return {
    summary:
      `${TOOL}: ${surface.triangles} surface triangles of '${caseId}' with ${fields.map((field) => field.name).join(', ') || 'no field'} ` +
      `(file ${sha256.slice(0, 12)}, ${bytes.length} bytes). Colour it with render_view overlay=cfd overlayOptions surfaceFile.`,
    affected: [caseId],
    isError: false,
    data: { caseId, resultsHash, file: { sha256, bytes: bytes.length }, triangles: surface.triangles, fields },
  };
}
