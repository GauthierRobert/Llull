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

interface BridgeResult {
  readonly a: number;
  readonly b: number;
  readonly verified: boolean;
  readonly reasons: readonly string[];
  readonly support: number;
  readonly supportBefore: number;
  readonly discoveryOverlap: number | null;
  readonly rmsAfter: number;
  readonly rmsReference: number;
  readonly rmsReferenceKind: string;
  readonly discoveryRms: number | null;
  readonly rotationDeg: number;
  readonly displacementM: number;
  readonly behind: readonly number[];
}

interface DiscoveryResult {
  readonly candidates: number;
  readonly tested: number;
  readonly truncated: boolean;
  readonly maxCandidatePairs: number;
  readonly minOverlap: number;
  readonly loopToleranceDeg: number;
  readonly loopToleranceFraction: number;
  readonly seed: number;
  readonly ransacIterations: number;
  readonly unresolved: readonly { dropped: readonly number[]; surviving: readonly (readonly number[])[] }[];
  readonly edges: readonly PairResult[];
  readonly dropped: readonly PairResult[];
  readonly bridges: readonly BridgeResult[];
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const nullableNumber = (value: unknown): boolean => value === null || isNumber(value);
const isIndexPair = (value: unknown, stations: number): boolean =>
  Array.isArray(value) && value.length === 2 && value.every((v) => Number.isInteger(v) && v >= 0 && v < stations);

function isPair(value: unknown, stations: number): value is PairResult {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  const alternative = p['strongestAlternative'];
  return (
    isIndexPair([p['a'], p['b']], stations) &&
    typeof p['verdict'] === 'string' &&
    isNumber(p['boundsOverlap']) &&
    ['inlierRatio', 'overlap', 'coreOverlap', 'rms'].every((key) => nullableNumber(p[key])) &&
    isNumber(p['alternatives']) &&
    (alternative === null ||
      (typeof alternative === 'object' &&
        alternative !== undefined &&
        ['overlap', 'rotationDeg', 'translationM'].every((key) => isNumber((alternative as Record<string, unknown>)[key])))) &&
    (p['detail'] === null || typeof p['detail'] === 'string')
  );
}

/** A bridge is one of the kept edges, its `behind` stations are real and exclude the gauge, its numbers are in range. */
function isBridge(value: unknown, stations: number, gauge: number, kept: ReadonlySet<string>): value is BridgeResult {
  if (typeof value !== 'object' || value === null) return false;
  const b = value as Record<string, unknown>;
  const fraction = (key: string): boolean => isNumber(b[key]) && b[key] >= 0 && b[key] <= 1;
  const positive = (key: string): boolean => isNumber(b[key]) && b[key] >= 0;
  return (
    isIndexPair([b['a'], b['b']], stations) &&
    kept.has(`${String(b['a'])}-${String(b['b'])}`) &&
    typeof b['verified'] === 'boolean' &&
    Array.isArray(b['reasons']) &&
    b['reasons'].every((r) => typeof r === 'string') &&
    ['support', 'supportBefore'].every(fraction) &&
    ['rmsAfter', 'rmsReference', 'rotationDeg', 'displacementM'].every(positive) &&
    typeof b['rmsReferenceKind'] === 'string' &&
    ['discoveryOverlap', 'discoveryRms'].every((key) => nullableNumber(b[key])) &&
    Array.isArray(b['behind']) &&
    b['behind'].length > 0 &&
    b['behind'].every((s) => Number.isInteger(s) && s >= 0 && s < stations && s !== gauge)
  );
}

/** The discovery report with every pair, index and number checked (the answer of a native binary is not trusted blindly). */
function isDiscovery(value: unknown, stations: number, gauge: number): value is DiscoveryResult {
  if (typeof value !== 'object' || value === null) return false;
  const d = value as Record<string, unknown>;
  const list = (key: string): boolean => Array.isArray(d[key]) && (d[key] as unknown[]).every((p) => isPair(p, stations));
  return (
    list('edges') &&
    list('dropped') &&
    Array.isArray(d['bridges']) &&
    d['bridges'].every((b) =>
      isBridge(b, stations, gauge, new Set((d['edges'] as { a: number; b: number }[]).map((edge) => `${edge.a}-${edge.b}`))),
    ) &&
    Array.isArray(d['unresolved']) &&
    d['unresolved'].every(
      (u: unknown) =>
        typeof u === 'object' &&
        u !== null &&
        isIndexPair((u as Record<string, unknown>)['dropped'], stations) &&
        Array.isArray((u as Record<string, unknown>)['surviving']) &&
        ((u as Record<string, unknown>)['surviving'] as unknown[]).every((s) => isIndexPair(s, stations)),
    ) &&
    [
      'candidates',
      'tested',
      'maxCandidatePairs',
      'minOverlap',
      'loopToleranceDeg',
      'loopToleranceFraction',
      'seed',
      'ransacIterations',
    ].every((key) => isNumber(d[key])) &&
    typeof d['truncated'] === 'boolean'
  );
}

/** Verdicts that mean a wrong or unreliable alignment was found (not just a missing or weak overlap): they are warned about. */
const WARNED = new Set(['ambiguous', 'inconsistent']);

/** `data.discovery`, its warnings and the summary clause, with the station ids and document units. */
function discoveryNote(doc: CadDocument, ids: readonly string[], found: DiscoveryResult): DiscoveryNote {
  const name = (station: number | undefined): string => (station === undefined ? '' : (ids[station] ?? ''));
  const pairName = (edge: readonly number[]): { fixed: string; moving: string } => ({ fixed: name(edge[0]), moving: name(edge[1]) });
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
  const bridge = (b: BridgeResult): Record<string, unknown> => ({
    fixed: name(b.a),
    moving: name(b.b),
    verified: b.verified,
    reasons: b.reasons,
    support: b.support,
    supportBefore: b.supportBefore,
    discoveryOverlap: b.discoveryOverlap,
    rmsAfter: fromM(doc, b.rmsAfter),
    rmsReference: fromM(doc, b.rmsReference),
    rmsReferenceKind: b.rmsReferenceKind,
    discoveryRms: b.discoveryRms === null ? null : fromM(doc, b.discoveryRms),
    rotationDeg: b.rotationDeg,
    displacement: fromM(doc, b.displacementM),
    behind: b.behind.map(name),
  });
  const failed = found.bridges.filter((b) => !b.verified);
  const unproven = [...new Set(found.unresolved.flatMap((u) => [u.dropped, ...u.surviving].flat()))].sort((x, y) => x - y);
  const behindBridge = [...new Set(failed.flatMap((b) => b.behind))].sort((x, y) => x - y);
  const listed = found.dropped.map((p) => `${name(p.a)} - ${name(p.b)} ${p.verdict}`);
  return {
    data: {
      candidates: found.candidates,
      tested: found.tested,
      truncated: found.truncated,
      maxCandidatePairs: found.maxCandidatePairs,
      minOverlap: found.minOverlap,
      loopToleranceDeg: found.loopToleranceDeg,
      loopToleranceFraction: found.loopToleranceFraction,
      seed: found.seed,
      ransacIterations: found.ransacIterations,
      unresolved: found.unresolved.map((u) => ({
        dropped: pairName(u.dropped),
        surviving: u.surviving.map(pairName),
        note: 'the dropped pair won only the tie-break (lowest inlier ratio) among equally inconsistent pairs: the surviving pairs are unproven',
      })),
      edges: found.edges.map(pair),
      dropped: found.dropped.map(pair),
      bridges: found.bridges.map(bridge),
    },
    unverified: [
      ...unproven.map((station) => ({
        station,
        reason: 'an automatically discovered edge was chosen by tie-break among equally inconsistent pairs (unresolved triangle)',
      })),
      ...behindBridge
        .filter((station) => !unproven.includes(station))
        .map((station) => ({
          station,
          reason:
            'it rests on a bridge edge (on no cycle) that failed its verification at the adjusted poses (SCN_REG_BUNDLE_BRIDGE_UNVERIFIED)',
        })),
    ],
    seed: found.seed,
    thresholds: { minOverlap: found.minOverlap, ransacIterations: found.ransacIterations, maxCandidatePairs: found.maxCandidatePairs },
    warnings: [
      ...found.unresolved.map((u) => ({
        code: 'SCN_REG_BUNDLE_EDGE_DROPPED',
        message: `${name(u.dropped[0])} - ${name(u.dropped[1])} was dropped only by the tie-break among equally inconsistent pairs (${u.surviving.map((s) => `${name(s[0])} - ${name(s[1])}`).join(', ')} survive unproven): the stations of those pairs are unverified`,
      })),
      ...failed.map((b) => ({
        code: 'SCN_REG_BUNDLE_BRIDGE_UNVERIFIED',
        message: `${name(b.a)} - ${name(b.b)} is the only link of ${b.behind.map(name).join(', ')} and failed its verification at the adjusted poses (${b.reasons.join('; ')}): those stations are unverified, check the pair (compute_registration targets) or add an overlapping station that closes a loop`,
      })),
      ...found.dropped
        .filter((p) => WARNED.has(p.verdict))
        .map((p) => ({
          code: 'SCN_REG_BUNDLE_EDGE_DROPPED',
          message: `${name(p.a)} - ${name(p.b)}: ${p.verdict}, not used${p.detail === null ? '' : ` (${p.detail})`}`,
        })),
    ],
    summary: `edges found automatically: ${found.edges.length} of ${found.tested} tested pair(s) kept${listed.length > 0 ? `, dropped ${listed.join('; ')}` : ''}${found.bridges.length > 0 ? `; ${found.bridges.length} bridge edge(s) on no cycle (${found.bridges.map((b) => `${name(b.a)} - ${name(b.b)} ${b.verified ? 'verified' : 'UNVERIFIED'}`).join(', ')})` : ''}${found.truncated ? `; ${found.candidates - found.tested} lower-ranked pair(s) not tested (maxCandidatePairs)` : ''}`,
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
  if (!wellFormed(ran.result, ids.length) || !isDiscovery(found, ids.length, gauge))
    return refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', 'the native bundle answer is malformed', [...ids]);
  return bundleReport(doc, { ids }, gauge, access.clouds, ran, discoveryNote(doc, ids, found));
}
