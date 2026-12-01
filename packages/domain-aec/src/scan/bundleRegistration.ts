/**
 * compute_bundle_registration (TECHNICAL_SPEC §13.15, FR-SCN-25): N stations adjusted jointly over their pairwise edges (native
 * `register_bundle`), one RegistrationRecord per non-fixed station for apply_registration. Never changes the document (TR-SCN-04).
 */

import type { CloudReference, RegistrationRecord } from '@aec/scan/types';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Mat4, PointCloudPort } from '@core/model/pointCloud';
import { defineCommand, z } from '@core/commands/schema';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { report } from '@core/commands/noop';
import { cloudAccess, isAccess } from './access';
import { refuseScan } from './codes';
import { isSuccess, runOp } from './compute';
import { invertAffine, isRigid, multiply } from './mat4';
import { fromM, toM } from './model';
import { recordOf } from './registrationPhases';
import { cloudIdParam } from './schemas';

const COMMAND = 'compute_bundle_registration';
/** Named quality gate (AF-31): a station's bundle RMS above 2 x its point spacing marks its record unverified. */
const RMS_SPACING_FACTOR = 2;
/** An edge whose matched fraction falls below this is "not converged" (the ICP rule of compute_registration). */
const MIN_OVERLAP = 0.1;

interface EdgeResult {
  readonly a: number;
  readonly b: number;
  readonly pairs: number;
  readonly overlap: number;
  readonly rmsBefore: number;
  readonly rmsAfter: number;
}

interface CycleResult {
  readonly stations: readonly number[];
  readonly closingEdge: number;
  readonly rotationDegBefore: number;
  readonly translationMBefore: number;
  readonly closingRmsBefore: number;
  readonly closingRmsAfter: number;
}

const edgeParam = z
  .object({
    fixed: cloudIdParam.describe('Cloud id of one station of the pair (the "fixed" side: the surface the other is matched to).'),
    moving: cloudIdParam.describe('Cloud id of the other station of the pair.'),
    initial: z
      .array(z.number())
      .length(16)
      .optional()
      .describe(
        'Initial relative transform of this pair: a record transform (moving asset frame -> fixed asset frame, row-major 4 x 4, translation in METRES), ' +
          'e.g. data.record.transform of compute_registration method global / targets. Omit = the clouds as currently placed.',
      ),
  })
  .describe('One pair of overlapping stations. Each unordered pair once.');

/** The stations in order of first appearance and the edge list of the op (indices into the stations, `initial` in document metres). */
function graphOf(
  edges: readonly z.infer<typeof edgeParam>[],
  clouds: ReadonlyMap<string, CloudReference>,
): { ids: string[]; edges: { a: number; b: number; initial?: Mat4 }[] } | string {
  const ids: string[] = [];
  const indexOf = (id: string): number => {
    const found = ids.indexOf(id);
    if (found >= 0) return found;
    ids.push(id);
    return ids.length - 1;
  };
  const listed = edges.map((edge) => ({ a: indexOf(edge.fixed), b: indexOf(edge.moving), edge }));
  const out: { a: number; b: number; initial?: Mat4 }[] = [];
  for (const { a, b, edge } of listed) {
    const fixed = clouds.get(edge.fixed);
    const moving = clouds.get(edge.moving);
    if (edge.initial === undefined || fixed === undefined || moving === undefined) {
      out.push({ a, b });
      continue;
    }
    const inverse = invertAffine(moving.transform);
    if (inverse === null) return `the transform of ${edge.moving} is not invertible`;
    out.push({ a, b, initial: multiply(fixed.transform, multiply(edge.initial, inverse)) });
  }
  return { ids, edges: out };
}

interface BundleGraph {
  readonly ids: readonly string[];
  readonly edges: readonly { a: number; b: number; initial?: Mat4 }[];
}

/** Every station of the edges, attached and in the store, with the one port that serves them. */
function accessAll(
  doc: CadDocument,
  edges: readonly z.infer<typeof edgeParam>[],
  ctx: Parameters<typeof cloudAccess>[3],
): { port: PointCloudPort; clouds: Map<string, CloudReference> } | CommandResult {
  const clouds = new Map<string, CloudReference>();
  let port: PointCloudPort | null = null;
  for (const [index, edge] of edges.entries()) {
    for (const side of ['fixed', 'moving'] as const) {
      const access = cloudAccess(doc, COMMAND, edge[side], ctx, `edges[${index}].${side}`);
      if (!isAccess(access)) return access;
      clouds.set(edge[side], access.cloud);
      port ??= access.port;
    }
  }
  return port === null ? refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', 'no edges', [], ['edges']) : { port, clouds };
}

/** One record per non-gauge station, its numbers from the edges it sits on. */
function recordsOf(
  graph: BundleGraph,
  gauge: number,
  clouds: ReadonlyMap<string, CloudReference>,
  result: Readonly<Record<string, unknown>>,
  provenance: { device: 'cpu' | 'gpu'; deterministic: boolean; binary: string },
): { id: string; record: Omit<RegistrationRecord, 'id'>; exceeded: string | null }[] {
  const poses = result['poses'] as readonly Mat4[];
  const measured = result['edges'] as readonly EdgeResult[];
  const spacing = result['stationSpacing'] as readonly number[];
  const weakStations = result['weakStations'] as readonly number[];
  const fixedCloud = clouds.get(graph.ids[gauge] ?? '');
  return graph.ids.flatMap((id, station) => {
    const moving = clouds.get(id);
    const pose = poses[station];
    if (station === gauge || fixedCloud === undefined || moving === undefined || pose === undefined) return [];
    const incident = measured.filter((edge) => edge.a === station || edge.b === station);
    const rms = Math.sqrt(incident.reduce((sum, edge) => sum + edge.rmsAfter ** 2, 0) / incident.length);
    const overlap = minOf(incident.map((edge) => edge.overlap));
    const limit = RMS_SPACING_FACTOR * (spacing[station] ?? Number.POSITIVE_INFINITY);
    const weak = weakStations.includes(station);
    const reason =
      rms > limit
        ? 'bundle RMS above 2 x the raw point spacing'
        : weak
          ? 'weakly constrained (a planar-only link leaves a direction free)'
          : null;
    const record: Omit<RegistrationRecord, 'id'> = {
      fixed: fixedCloud.id,
      moving: id,
      method: 'bundle',
      transform: recordOf(fixedCloud, moving, pose),
      quality: {
        rms,
        overlap,
        iterations: result['iterations'] as number,
        converged: result['converged'] === true && overlap >= MIN_OVERLAP,
      },
      status: reason === null ? 'computed' : 'unverified',
      provenance: {
        method: 'bundle',
        algorithmVersion: `${provenance.binary || 'llull-compute'}/bundle-1`,
        device: provenance.device,
        deterministic: provenance.deterministic,
      },
    };
    return [{ id, record, exceeded: reason === null ? null : `${id}: ${reason}` }];
  });
}

const wellFormed = (result: Readonly<Record<string, unknown>>, stations: number): boolean =>
  Array.isArray(result['poses']) &&
  result['poses'].length === stations &&
  Array.isArray(result['edges']) &&
  Array.isArray(result['cycles']) &&
  Array.isArray(result['stationSpacing']) &&
  Array.isArray(result['weakStations']);

/**
 * @failure SCN_CLOUD_NOT_FOUND / SCN_ASSET_*; same cloud in an edge -> SCN_REG_SAME_CLOUD; fixed not a station / repeated pair / bad index ->
 *   SCN_REG_BUNDLE_GRAPH; stations not linked to the fixed one -> SCN_REG_BUNDLE_DISCONNECTED; > 64 stations, > 256 edges or the point cap or a station over 5 million raw points ->
 *   SCN_REG_BUNDLE_LIMIT; a thin station -> SCN_REG_BUNDLE_TOO_FEW_POINTS; an edge without overlap -> SCN_REG_BUNDLE_NO_OVERLAP; not converged or an
 *   edge overlap < 10 % -> SCN_REG_NOT_CONVERGED (data.records present, never applied); no binary -> NATIVE_TOOL_MISSING
 * @invariant read-only: the document is returned unchanged; each record moves one station onto the fixed one, which never moves (gauge)
 */
export const computeBundleRegistration = defineCommand({
  name: 'compute_bundle_registration',
  description:
    'Read-only: multi-station bundle adjustment. Registers N scan stations JOINTLY instead of chaining pairwise results, which accumulates drift so ' +
    'that a loop (station 1 -> 2 -> ... -> N -> 1) does not close. Give the pairs of overlapping stations in `edges` (each with an optional ' +
    'initial relative transform, e.g. from compute_registration global / targets or an earlier registration; omitted = as placed). All station ' +
    'poses (6 degrees of freedom each) are optimised together by Levenberg-Marquardt on the stacked point-to-plane residuals of every edge (voxel ' +
    "downsample, Huber loss, correspondences re-found each iteration). The `fixed` station (default: the first edge's fixed cloud) is the gauge and " +
    'never moves: pick the one already registered to the model. Returns data.records, one record per other station (method "bundle", moving = the ' +
    'station, fixed = the gauge) for apply_registration, per-edge RMS before / after, and for every independent loop the misclosure of the supplied ' +
    'transforms around it (degrees, document units) plus the closing edge\'s RMS before / after. A record is "unverified" when a station\'s RMS is above 2 x ' +
    'its RAW point spacing (median nearest-neighbour distance of the full-resolution station) or when the station is weakly constrained (a planar-only link leaves a direction free: data.weakStations); the whole bundle is refused (SCN_REG_NOT_CONVERGED, records in data, never applied) when it did not converge or an edge ' +
    'overlaps under 10 %. Correspondences are searched within 20 voxels, so a start further off needs compute_registration method global first ' +
    '(SCN_REG_BUNDLE_NO_OVERLAP). Each station is read and downsampled one at a time. Caps: 2 to 64 stations, 1 to 256 edges, 200000 downsampled points per station, 5 million raw points per station (a larger one is refused SCN_REG_BUNDLE_LIMIT: crop it first with set_scan_crop). `initial` must be a rigid motion. Disconnected edge graph: SCN_REG_BUNDLE_DISCONNECTED. ' +
    'Numerics run in the native llull-compute (deterministic, no randomness).',
  annotations: { readOnly: true },
  params: z.object({
    edges: z.array(edgeParam).min(1).describe('Pairs of overlapping stations; together they must connect every station to `fixed`.'),
    fixed: cloudIdParam.optional().describe('The gauge station: it keeps its placement (default: the fixed cloud of the first edge).'),
    voxelSize: z
      .number()
      .positive()
      .optional()
      .describe(
        'Downsample voxel edge in document units (default: scene diagonal / 150, grown until every station fits maxPointsPerStation).',
      ),
    maxPointsPerStation: z
      .number()
      .int()
      .min(30)
      .max(200000)
      .optional()
      .describe('Points kept per station after the downsample, 30 to 200000 (default 30000).'),
    maxIterations: z
      .number()
      .int()
      .positive()
      .max(200)
      .optional()
      .describe('Outer iteration cap, 1 to 200, correspondences re-found each time (default 30).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { edges, voxelSize, maxPointsPerStation, maxIterations } = params;
    const same = edges.find((edge) => edge.fixed === edge.moving);
    if (same !== undefined)
      return refuseScan(doc, COMMAND, 'SCN_REG_SAME_CLOUD', 'an edge joins a cloud to itself', [same.fixed], ['edges']);
    const skewed = edges.find((edge) => edge.initial !== undefined && !isRigid(edge.initial));
    if (skewed !== undefined)
      return refuseScan(
        doc,
        COMMAND,
        'SCN_REG_BUNDLE_GRAPH',
        `the initial transform of ${skewed.fixed} - ${skewed.moving} is not a rigid motion`,
        [skewed.fixed, skewed.moving],
        ['edges'],
      );
    const access = accessAll(doc, edges, ctx);
    if ('document' in access) return access;
    const graph = graphOf(edges, access.clouds);
    if (typeof graph === 'string') return refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', graph, [], ['edges']);
    const gaugeId = params.fixed ?? edges[0]?.fixed ?? '';
    const gauge = graph.ids.indexOf(gaugeId);
    if (gauge < 0)
      return refuseScan(doc, COMMAND, 'SCN_REG_BUNDLE_GRAPH', `the fixed station ${gaugeId} is in no edge`, [gaugeId], ['fixed']);
    const stations = graph.ids.flatMap((id) => access.clouds.get(id) ?? []);
    const ran = runOp(doc, COMMAND, access.port, 'register_bundle', stations, {
      edges: graph.edges,
      fixed: gauge,
      ...(voxelSize !== undefined ? { voxelSize: toM(doc, voxelSize) } : {}),
      ...(maxPointsPerStation !== undefined ? { maxPointsPerStation } : {}),
      ...(maxIterations !== undefined ? { maxIterations } : {}),
    });
    if (!isSuccess(ran)) return ran;
    if (!wellFormed(ran.result, graph.ids.length))
      return refuseScan(doc, COMMAND, 'SCN_PARAM_INVALID', 'the native bundle answer is malformed', [...graph.ids]);
    return bundleReport(doc, graph, gauge, access.clouds, ran);
  },
});

function bundleReport(
  doc: CadDocument,
  graph: BundleGraph,
  gauge: number,
  clouds: ReadonlyMap<string, CloudReference>,
  ran: { result: Readonly<Record<string, unknown>>; provenance: { device: 'cpu' | 'gpu'; deterministic: boolean; binary: string } },
): CommandResult {
  const { result } = ran;
  const stations = recordsOf(graph, gauge, clouds, result, ran.provenance);
  const measured = result['edges'] as readonly EdgeResult[];
  const cycles = result['cycles'] as readonly CycleResult[];
  const name = (station: number): string => graph.ids[station] ?? '';
  const exceeded = stations.flatMap((entry) => (entry.exceeded === null ? [] : [entry.exceeded]));
  const unconverged = stations.filter((entry) => entry.record.quality?.converged !== true).map((entry) => entry.id);
  const data = {
    records: stations.map((entry) => entry.record),
    fixed: name(gauge),
    stations: graph.ids,
    edges: measured.map((edge) => ({
      fixed: name(edge.a),
      moving: name(edge.b),
      pairs: edge.pairs,
      overlap: edge.overlap,
      rmsBefore: fromM(doc, edge.rmsBefore),
      rmsAfter: fromM(doc, edge.rmsAfter),
    })),
    cycles: cycles.map((cycle) => ({
      stations: cycle.stations.map(name),
      closingEdge: cycle.closingEdge,
      misclosureRotationDeg: cycle.rotationDegBefore,
      misclosureTranslation: fromM(doc, cycle.translationMBefore),
      closingEdgeRmsBefore: fromM(doc, cycle.closingRmsBefore),
      closingEdgeRmsAfter: fromM(doc, cycle.closingRmsAfter),
    })),
    rms: { before: fromM(doc, result['rmsBefore'] as number), after: fromM(doc, result['rmsAfter'] as number) },
    iterations: result['iterations'],
    converged: result['converged'],
    voxel: fromM(doc, result['voxel'] as number),
    unit: doc.units,
    warnings: exceeded.map((message) => ({ code: 'SCN_REGISTRATION_UNVERIFIED', message })),
  };
  if (unconverged.length > 0)
    return {
      ...refuseScan(
        doc,
        COMMAND,
        'SCN_REG_NOT_CONVERGED',
        `the bundle did not converge or an edge overlaps under ${MIN_OVERLAP * 100} % (stations ${unconverged.join(', ')})`,
        unconverged,
      ),
      data,
    };
  const worst = maxOf([0, ...cycles.map((cycle) => cycle.translationMBefore)]);
  return report(
    doc,
    `Bundle of ${graph.ids.length} stations over ${measured.length} edges, fixed ${name(gauge)}: RMS ${fromM(doc, result['rmsBefore'] as number).toPrecision(4)} -> ${fromM(doc, result['rmsAfter'] as number).toPrecision(4)} ${doc.units}` +
      `, ${cycles.length} loop(s)${cycles.length > 0 ? ` (supplied misclosure up to ${fromM(doc, worst).toPrecision(4)} ${doc.units})` : ''}, ${stations.length} record(s)` +
      `${exceeded.length > 0 ? ` (${exceeded.join('; ')})` : ''}. Apply each with apply_registration record=<data.records[i]>.`,
    data,
  );
}
