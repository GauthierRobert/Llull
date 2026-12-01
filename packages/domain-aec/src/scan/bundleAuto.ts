/**
 * compute_bundle_registration with `edges: "auto"` (TECHNICAL_SPEC §13.16): the native op discovers the pairs of overlapping stations itself
 * (bounding-box ranking, global registration per candidate pair, ambiguity / overlap / loop-consistency gates), then adjusts the discovered graph.
 */

import type { CloudReference } from '@aec/scan/types';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { PointCloudPort } from '@core/model/pointCloud';
import { cloudAccess, isAccess } from './access';
import { bundleReport, type DiscoveryNote, wellFormed } from './bundleReport';
import { refuseScan } from './codes';
import { isSuccess, runOp } from './compute';
import { fromM, toM } from './model';

const COMMAND = 'compute_bundle_registration';

/** The fields of compute_bundle_registration that belong to the automatic mode. */
export interface AutoParams {
  readonly stations?: readonly string[] | undefined;
  readonly fixed?: string | undefined;
  readonly voxelSize?: number | undefined;
  readonly maxPointsPerStation?: number | undefined;
  readonly maxIterations?: number | undefined;
  readonly maxCandidatePairs?: number | undefined;
  readonly minOverlap?: number | undefined;
  readonly ransacIterations?: number | undefined;
  readonly seed?: number | undefined;
  readonly globalVoxelSize?: number | undefined;
}

interface PairResult {
  readonly a: number;
  readonly b: number;
  readonly boundsOverlap: number;
  readonly verdict: string;
  readonly inlierRatio: number | null;
  readonly overlap: number | null;
  readonly coreOverlap: number | null;
  readonly rms: number | null;
  readonly alternatives: number;
  readonly strongestAlternative: { overlap: number; rotationDeg: number; translationM: number } | null;
  readonly detail: string | null;
}

interface DiscoveryResult {
  readonly candidates: number;
  readonly tested: number;
  readonly truncated: boolean;
  readonly maxCandidatePairs: number;
  readonly minOverlap: number;
  readonly loopToleranceDeg: number;
  readonly loopToleranceM: number;
  readonly edges: readonly PairResult[];
  readonly dropped: readonly PairResult[];
}

const isDiscovery = (value: unknown): value is DiscoveryResult =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as DiscoveryResult).edges) &&
  Array.isArray((value as DiscoveryResult).dropped) &&
  typeof (value as DiscoveryResult).tested === 'number' &&
  typeof (value as DiscoveryResult).loopToleranceM === 'number';

/** Verdicts that mean a wrong or unreliable alignment was found (not just a missing or weak overlap): they are warned about. */
const WARNED = new Set(['ambiguous', 'inconsistent']);

/** `data.discovery`, its warnings and the summary clause, with the station ids and document units. */
function discoveryNote(doc: CadDocument, ids: readonly string[], found: DiscoveryResult): DiscoveryNote {
  const name = (station: number): string => ids[station] ?? '';
  const pair = (p: PairResult): Record<string, unknown> => ({
    fixed: name(p.a),
    moving: name(p.b),
    verdict: p.verdict,
    boundsOverlap: p.boundsOverlap,
    inlierRatio: p.inlierRatio,
    overlap: p.overlap,
    coreOverlap: p.coreOverlap,
    rms: p.rms === null ? null : fromM(doc, p.rms),
    alternatives: p.alternatives,
    strongestAlternative:
      p.strongestAlternative === null
        ? null
        : {
            overlap: p.strongestAlternative.overlap,
            rotationDeg: p.strongestAlternative.rotationDeg,
            translation: fromM(doc, p.strongestAlternative.translationM),
          },
    detail: p.detail,
  });
  const listed = found.dropped.map((p) => `${name(p.a)} - ${name(p.b)} ${p.verdict}`);
  return {
    data: {
      candidates: found.candidates,
      tested: found.tested,
      truncated: found.truncated,
      maxCandidatePairs: found.maxCandidatePairs,
      minOverlap: found.minOverlap,
      loopToleranceDeg: found.loopToleranceDeg,
      loopTolerance: fromM(doc, found.loopToleranceM),
      edges: found.edges.map(pair),
      dropped: found.dropped.map(pair),
    },
    warnings: found.dropped
      .filter((p) => WARNED.has(p.verdict))
      .map((p) => ({
        code: 'SCN_REG_BUNDLE_EDGE_DROPPED',
        message: `${name(p.a)} - ${name(p.b)}: ${p.verdict}, not used${p.detail === null ? '' : ` (${p.detail})`}`,
      })),
    summary: `edges found automatically: ${found.edges.length} of ${found.tested} tested pair(s) kept${listed.length > 0 ? `, dropped ${listed.join('; ')}` : ''}${found.truncated ? `; ${found.candidates - found.tested} lower-ranked pair(s) not tested (maxCandidatePairs)` : ''}`,
  };
}

/** Every station attached and in the store, with the one port that serves them. */
function accessStations(
  doc: CadDocument,
  ids: readonly string[],
  ctx: Parameters<typeof cloudAccess>[3],
): { port: PointCloudPort; clouds: Map<string, CloudReference> } | CommandResult {
  const clouds = new Map<string, CloudReference>();
  let port: PointCloudPort | null = null;
  for (const [index, id] of ids.entries()) {
    const access = cloudAccess(doc, COMMAND, id, ctx, `stations[${index}]`);
    if (!isAccess(access)) return access;
    clouds.set(id, access.cloud);
    port ??= access.port;
  }
  return port === null ? refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', 'no stations', [], ['stations']) : { port, clouds };
}

/**
 * @failure no / fewer than 2 / repeated `stations` -> SCN_PARAM_INVALID; `fixed` not a station -> SCN_REG_BUNDLE_GRAPH; the kept pairs leave several
 *   groups -> SCN_REG_BUNDLE_DISCONNECTED (the groups and the dropped pairs are in the message); caps -> SCN_REG_BUNDLE_LIMIT
 */
export function runAutoBundle(doc: CadDocument, params: AutoParams, ctx: Parameters<typeof cloudAccess>[3]): CommandResult {
  const ids = params.stations;
  if (ids === undefined)
    return refuseScan(
      doc,
      COMMAND,
      'SCN_PARAM_INVALID',
      'edges "auto" (or no edges) needs `stations`: the cloud ids to register',
      [],
      ['stations'],
    );
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
  if (repeated !== undefined)
    return refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', `station ${repeated} is listed twice`, [repeated], ['stations']);
  const gaugeId = params.fixed ?? ids[0] ?? '';
  const gauge = ids.indexOf(gaugeId);
  if (gauge < 0)
    return refuseScan(doc, COMMAND, 'SCN_REG_BUNDLE_GRAPH', `the fixed station ${gaugeId} is not in \`stations\``, [gaugeId], ['fixed']);
  const access = accessStations(doc, ids, ctx);
  if ('document' in access) return access;
  const ran = runOp(
    doc,
    COMMAND,
    access.port,
    'register_bundle',
    ids.flatMap((id) => access.clouds.get(id) ?? []),
    {
      edges: 'auto',
      fixed: gauge,
      ...(params.voxelSize !== undefined ? { voxelSize: toM(doc, params.voxelSize) } : {}),
      ...(params.maxPointsPerStation !== undefined ? { maxPointsPerStation: params.maxPointsPerStation } : {}),
      ...(params.maxIterations !== undefined ? { maxIterations: params.maxIterations } : {}),
      ...(params.maxCandidatePairs !== undefined ? { maxCandidatePairs: params.maxCandidatePairs } : {}),
      ...(params.minOverlap !== undefined ? { minOverlap: params.minOverlap } : {}),
      ...(params.ransacIterations !== undefined ? { ransacIterations: params.ransacIterations } : {}),
      ...(params.seed !== undefined ? { seed: params.seed } : {}),
      ...(params.globalVoxelSize !== undefined ? { globalVoxelSize: toM(doc, params.globalVoxelSize) } : {}),
    },
  );
  if (!isSuccess(ran)) return ran;
  const found = ran.result['discovery'];
  if (!wellFormed(ran.result, ids.length) || !isDiscovery(found))
    return refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', 'the native bundle answer is malformed', [...ids]);
  return bundleReport(doc, { ids }, gauge, access.clouds, ran, discoveryNote(doc, ids, found));
}
