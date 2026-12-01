/**
 * compute_bundle_registration (TECHNICAL_SPEC §13.15, FR-SCN-25): N stations adjusted jointly over their pairwise edges (native
 * `register_bundle`), one RegistrationRecord per non-fixed station for apply_registration. Never changes the document (TR-SCN-04).
 */

import type { CloudReference } from '@aec/scan/types';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Mat4, PointCloudPort } from '@core/model/pointCloud';
import { defineCommand, z } from '@core/commands/schema';
import { cloudAccess, isAccess } from './access';
import { refuseScan } from './codes';
import { isSuccess, runOp } from './compute';
import { invertAffine, isRigid, multiply } from './mat4';
import { runAutoBundle } from './bundleAuto';
import { bundleReport, wellFormed } from './bundleReport';
import { toM } from './model';
import { cloudIdParam } from './schemas';

const COMMAND = 'compute_bundle_registration';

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
    'that a loop (station 1 -> 2 -> ... -> N -> 1) does not close. Two ways to give the graph. (1) `edges` = the pairs of overlapping stations (each with an optional ' +
    'initial relative transform, e.g. from compute_registration global / targets or an earlier registration; omitted = as placed). All station ' +
    'poses (6 degrees of freedom each) are optimised together by Levenberg-Marquardt on the stacked point-to-plane residuals of every edge (voxel ' +
    "downsample, Huber loss, correspondences re-found each iteration). The `fixed` station (default: the first edge's fixed cloud) is the gauge and " +
    'never moves: pick the one already registered to the model. Returns data.records, one record per other station (method "bundle", moving = the ' +
    'station, fixed = the gauge) for apply_registration, per-edge RMS before / after, and for every independent loop the misclosure of the supplied ' +
    'transforms around it (degrees, document units) plus the closing edge\'s RMS before / after. A record is "unverified" when a station\'s RMS is above 2 x ' +
    'its RAW point spacing (median nearest-neighbour distance of the full-resolution station) or when the station is weakly constrained (a planar-only link leaves a direction free: data.weakStations); the whole bundle is refused (SCN_REG_NOT_CONVERGED, records in data, never applied) when it did not converge or an edge ' +
    'overlaps under 10 %. Correspondences are searched within 20 voxels, so a start further off needs compute_registration method global first ' +
    '(SCN_REG_BUNDLE_NO_OVERLAP). Each station is read and downsampled one at a time. Caps: 2 to 64 stations, 1 to 256 edges, 200000 downsampled points per station, 5 million raw points per station (a larger one is refused SCN_REG_BUNDLE_LIMIT: crop it first with set_scan_crop). `initial` must be a rigid motion. Disconnected edge graph: SCN_REG_BUNDLE_DISCONNECTED. ' +
    'Numerics run in the native llull-compute (deterministic, no randomness). ' +
    '(2) AUTOMATIC EDGES: `edges: "auto"` (or omit edges) with `stations` = the cloud ids and NO other edge input: the op ranks every station pair by the ' +
    "overlap of the stations' bounding boxes as placed (nearer centres next), tests the best `maxCandidatePairs` (default 45, at most 190) with the global " +
    'registration of compute_registration method global (FPFH features + seeded RANSAC + the barrier ambiguity test, `ransacIterations` samples per pair, `seed`), ' +
    "and keeps a pair as an edge, its global transform the edge's start, only when the alignment is unambiguous, at least `minOverlap` (default 0.15) of the moving " +
    "station lies on the fixed one AND it closes the triangles it sits on (a closure over 30 degrees or over 10 % of the three stations' bounding-box diagonal, measured at the stations, is a wrong alignment, " +
    'dropped `inconsistent`; an edge on no triangle cannot be judged this way: it is verified after the adjustment, see BRIDGES below; when several pairs of a triangle are equally inconsistent the weakest is dropped on a tie-break, reported in data.discovery.unresolved, and the stations of those pairs are `unverified`). Every other tested pair is dropped and REPORTED in ' +
    'data.discovery.dropped with its verdict (ambiguous, low_overlap, no_match, too_few_points, inconsistent), never used silently; data.discovery.edges ' +
    'holds the kept pairs with their inlier ratio, overlap, distinctive-point overlap and RMS, and ambiguous / inconsistent drops are also data.warnings ' +
    '(SCN_REG_BUNDLE_EDGE_DROPPED). BRIDGES: data.discovery.bridges lists every kept edge on no cycle (the only link of the stations behind it; the bundle cannot correct it) with its ' +
    'check at the adjusted poses: fraction of points supported (vs the same measure before the adjustment), point-to-plane RMS (vs 3 x the median of the OTHER kept edges) and how far the adjustment moved it ' +
    '(over 30 degrees or 10 % of the diagonal fails); a failing bridge is kept, warned SCN_REG_BUNDLE_BRIDGE_UNVERIFIED, and the stations behind it get `unverified` records; a bridge with no other edge (two stations) cannot be verified and is reported `not verifiable`. Then the usual bundle runs on the discovered graph. `fixed` defaults to the first station. If the kept pairs leave ' +
    'several groups of stations the command is refused SCN_REG_BUNDLE_DISCONNECTED naming the groups and the dropped pairs: link them with targets ' +
    '(compute_registration) or give explicit edges. Cost: one global registration per tested pair (seconds each; 45 pairs x 10000 samples by default, ' +
    'pairs x ransacIterations is capped at 5 million, SCN_REG_BUNDLE_LIMIT). Limits: the global step needs shared distinctive geometry (a purely planar ' +
    'overlap or a symmetric room is dropped or refused, never guessed), and a wrong bridge is flagged by its measured residuals, not proven right: an unflagged bridge is only as good as its ' +
    'RMS and overlap; the verification is for automatic edges only (explicit edges are your own, check data.edges).',
  annotations: { readOnly: true },
  params: z.object({
    edges: z
      .union([z.array(edgeParam).min(1), z.literal('auto')])
      .optional()
      .describe(
        'Pairs of overlapping stations; together they must connect every station to `fixed`. Or the word "auto" (also the default when omitted) to ' +
          'discover the pairs from `stations`.',
      ),
    stations: z
      .array(cloudIdParam)
      .min(2)
      .max(64)
      .optional()
      .describe('Automatic edges only: the cloud ids of the stations (2 to 64, each once). Not allowed together with explicit edges.'),
    fixed: cloudIdParam
      .optional()
      .describe('The gauge station: it keeps its placement (default: the fixed cloud of the first edge, or the first of `stations`).'),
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
    maxCandidatePairs: z
      .number()
      .int()
      .min(1)
      .max(190)
      .optional()
      .describe('Automatic edges only: how many of the best-ranked station pairs are tested, 1 to 190 (default 45).'),
    minOverlap: z
      .number()
      .gt(0)
      .max(1)
      .optional()
      .describe(
        "Automatic edges only: fraction (0 to 1, default 0.15) of the moving station's feature points that must lie on the fixed station at the global alignment for the pair to become an edge.",
      ),
    ransacIterations: z
      .number()
      .int()
      .min(1)
      .max(1000000)
      .optional()
      .describe(
        'Automatic edges only: RANSAC samples per tested pair, 1 to 1000000 (default 10000); pairs x samples is capped at 5 million.',
      ),
    seed: z
      .number()
      .int()
      .min(0)
      .max(4294967295)
      .optional()
      .describe('Automatic edges only: RANSAC seed, 0 to 2^32 - 1 (default 1). The same seed gives the same edges.'),
    globalVoxelSize: z
      .number()
      .positive()
      .optional()
      .describe(
        'Automatic edges only: voxel edge of the global registration in document units (default: its own automatic voxel, diagonal / 60).',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { edges } = params;
    if (edges === undefined || edges === 'auto') return runAutoBundle(doc, params, ctx);
    const automatic = ['stations', 'maxCandidatePairs', 'minOverlap', 'ransacIterations', 'seed', 'globalVoxelSize'] as const;
    const misplaced = automatic.filter((key) => params[key] !== undefined);
    if (misplaced.length > 0)
      return refuseScan(
        doc,
        COMMAND,
        'SCN_PARAM_INVALID',
        `${misplaced.join(', ')} only apply to automatic edges (edges: "auto"); with explicit edges they are ignored by the op, so they are refused`,
        [],
        misplaced.map(String),
      );
    return runExplicit(doc, edges, params, ctx);
  },
});

function runExplicit(
  doc: CadDocument,
  edges: readonly z.infer<typeof edgeParam>[],
  params: {
    fixed?: string | undefined;
    voxelSize?: number | undefined;
    maxPointsPerStation?: number | undefined;
    maxIterations?: number | undefined;
  },
  ctx: Parameters<typeof cloudAccess>[3],
): CommandResult {
  const { voxelSize, maxPointsPerStation, maxIterations } = params;
  const same = edges.find((edge) => edge.fixed === edge.moving);
  if (same !== undefined) return refuseScan(doc, COMMAND, 'SCN_REG_SAME_CLOUD', 'an edge joins a cloud to itself', [same.fixed], ['edges']);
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
  return bundleReport(doc, graph, gauge, access.clouds, ran, null);
}
