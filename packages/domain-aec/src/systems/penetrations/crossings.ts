/**
 * Crossing finder (FR-SVC-14, TR-SVC-07): service segments x hosts. Broad phase = the clash BVH over host extents (`solidIndex`, ascending host order, bit-identical to a full scan);
 * narrow phase = centreline against the host box / plate; hits of one service on one host that lie within 1.5 section diameters merge into one crossing (an elbow's chords, a flange
 * hub beside its pipe, the insulation envelope beside the bare body). A crossing is `opened` when the host already has an opening that holds it, `provided` when a provision is
 * linked to it, else `unopened`.
 * @invariant deterministic: crossings follow body order (services) then host order, ordinal = position among the crossings of the same service and host
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { pointInPolygon } from '@lib/polygon';
import { cross3, dot3, hypot3, scale3, sub3 } from '@lib/vec3';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import { CLASH_BVH_THRESHOLD, solidIndex } from '../../industrial/clash/clashBroadPhase';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { MIN_THROUGH_MM, planFootprint, sectionOutline, pointAt, segmentInBox, segmentInPolygon, segmentInSlab } from './geometry';
import { collectHosts, type Host } from './hosts';
import { getPenetrations, isFrozen, provisionsOf, type HostKind, type Provision, type ServiceKind } from './model';
import { collectServiceSegments, type ServiceSegment } from './sources';

export type CrossingStatus = 'unopened' | 'provided' | 'opened';

export interface Crossing {
  readonly key: string;
  readonly sourceId: string;
  readonly sourceKind: ServiceKind;
  readonly hostId: string;
  readonly hostKind: HostKind;
  readonly hostMark: string;
  readonly ordinal: number;
  /** Middle of the part of the service inside the host, mm. */
  readonly point: Vec3;
  readonly entry: Vec3;
  readonly exit: Vec3;
  /** Unit direction of the service through the host. */
  readonly axis: Vec3;
  /** Length of the service inside the host along its axis, mm. */
  readonly thicknessMm: number;
  readonly shape: 'round' | 'rect';
  readonly u: Vec3;
  readonly v: Vec3;
  /** Half section of the bare service (round: radius twice) and with insulation, mm. */
  readonly bareHalf: readonly [number, number];
  readonly outerHalf: readonly [number, number];
  /** Insulation thickness (outer - bare), mm. */
  readonly insulationMm: number;
  readonly status: CrossingStatus;
  readonly provisionId?: string;
  /** Ids of the clash bodies of the service that make up this crossing (solid and insulation envelope pieces). */
  readonly bodyIds: readonly string[];
  /** Whether the crossing is no longer a clash: opened, or covered by an approved / built provision whose snapshot still contains it. */
  readonly exempt: boolean;
}

interface Hit {
  readonly segment: ServiceSegment;
  readonly entry: Vec3;
  readonly exit: Vec3;
  readonly mid: Vec3;
  readonly through: number;
}

const aabb = (host: Host): OrientedBox => ({
  center: [
    (host.extent.min[0] + host.extent.max[0]) / 2,
    (host.extent.min[1] + host.extent.max[1]) / 2,
    (host.extent.min[2] + host.extent.max[2]) / 2,
  ],
  axes: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  half: [
    (host.extent.max[0] - host.extent.min[0]) / 2,
    (host.extent.max[1] - host.extent.min[1]) / 2,
    (host.extent.max[2] - host.extent.min[2]) / 2,
  ],
});

/** The part of `segment` inside `host`, or null. */
function hitOf(segment: ServiceSegment, host: Host): Hit | null {
  let interval = null;
  if (host.box !== undefined) interval = segmentInBox(segment.a, segment.b, host.box);
  else if (host.plate !== undefined) interval = segmentInSlab(segment.a, segment.b, host.plate.zBottom, host.plate.zTop);
  if (interval === null) return null;
  const [entry, exit] = [pointAt(segment.a, segment.b, interval[0]), pointAt(segment.a, segment.b, interval[1])];
  const through = hypot3(sub3(exit, entry));
  if (through < MIN_THROUGH_MM) return null;
  if (host.plate !== undefined && !segmentInPolygon(entry, exit, host.plate.polygon)) return null;
  return { segment, entry, exit, mid: pointAt(entry, exit, 0.5), through };
}

interface Cluster {
  readonly first: Hit;
  bare: [number, number] | null;
  outer: [number, number] | null;
  readonly bodyIds: string[];
}

const maxPair = (current: [number, number] | null, hit: Hit): [number, number] => [
  Math.max(current?.[0] ?? 0, hit.segment.halfU),
  Math.max(current?.[1] ?? 0, hit.segment.halfV),
];

function addHit(clusters: Cluster[], hit: Hit): void {
  const size = 3 * Math.max(hit.segment.halfU, hit.segment.halfV);
  const cluster = clusters.find((candidate) => {
    const reach = Math.max(size, 3 * Math.max(candidate.first.segment.halfU, candidate.first.segment.halfV));
    return hypot3(sub3(hit.mid, candidate.first.mid)) <= reach;
  });
  const target = cluster ?? { first: hit, bare: null, outer: null, bodyIds: [] };
  if (!target.bodyIds.includes(hit.segment.bodyId)) target.bodyIds.push(hit.segment.bodyId);
  if (hit.segment.body === 'solid') target.bare = maxPair(target.bare, hit);
  else target.outer = maxPair(target.outer, hit);
  if (cluster === undefined) clusters.push(target);
}

/** Whether the host already holds an opening around the (insulated) service. */
function alreadyOpen(host: Host, crossing: Pick<Crossing, 'entry' | 'exit' | 'u' | 'v' | 'shape' | 'outerHalf' | 'point'>): boolean {
  if (host.plate !== undefined) {
    const outline = planFootprint(
      crossing.entry,
      crossing.exit,
      crossing.u,
      crossing.v,
      crossing.shape,
      crossing.outerHalf[0],
      crossing.outerHalf[1],
      0,
      false,
    );
    return host.plate.openings.some((opening) => outline.every((point) => pointInPolygon(point, opening)));
  }
  if (host.wall !== undefined) {
    const { wall, holes } = host.wall;
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    const unit: Vec3 = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length, 0];
    const outline = [crossing.entry, crossing.exit].flatMap((end) =>
      sectionOutline(end, crossing.u, crossing.v, crossing.shape, crossing.outerHalf[0], crossing.outerHalf[1], 0, false),
    );
    const alongs = outline.map((point) => dot3(sub3(point, [wall.start[0], wall.start[1], 0]), unit));
    const zs = outline.map((point) => point[2]);
    return holes.some(
      (hole) =>
        minOf(alongs) >= hole.along[0] - 1e-6 &&
        maxOf(alongs) <= hole.along[1] + 1e-6 &&
        minOf(zs) >= hole.z[0] - 1e-6 &&
        maxOf(zs) <= hole.z[1] + 1e-6,
    );
  }
  if (host.memberHoles !== undefined && host.box !== undefined && host.memberHoles.length > 0) {
    const { box } = host;
    const origin = sub3(box.center, scale3(box.axes[2], box.half[2]));
    const outline = [crossing.entry, crossing.exit].flatMap((end) =>
      sectionOutline(end, crossing.u, crossing.v, crossing.shape, crossing.outerHalf[0], crossing.outerHalf[1], 0, false),
    );
    const local = outline.map((point) => ({
      along: dot3(sub3(point, origin), box.axes[2]),
      across: dot3(sub3(point, box.center), box.axes[1]),
    }));
    return host.memberHoles.some((hole) =>
      local.every((p) =>
        hole.round
          ? Math.hypot(p.along - hole.alongMm, p.across - hole.acrossMm) <= hole.widthMm / 2 + 1e-6
          : Math.abs(p.along - hole.alongMm) <= hole.widthMm / 2 + 1e-6 && Math.abs(p.across - hole.acrossMm) <= hole.heightMm / 2 + 1e-6,
      ),
    );
  }
  return false;
}

function crossingOf(cluster: Cluster, host: Host, ordinal: number): Omit<Crossing, 'status' | 'provisionId' | 'exempt'> {
  const { first } = cluster;
  const { segment } = first;
  const bare = cluster.bare ?? maxPair(null, first);
  const outer: [number, number] =
    cluster.outer === null ? bare : [Math.max(cluster.outer[0], bare[0]), Math.max(cluster.outer[1], bare[1])];
  const delta = sub3(segment.b, segment.a);
  const axis = scale3(delta, 1 / (hypot3(delta) || 1));
  return {
    key: `${segment.sourceId}|${host.id}|${ordinal}`,
    sourceId: segment.sourceId,
    sourceKind: segment.kind,
    hostId: host.id,
    hostKind: host.kind,
    hostMark: host.mark,
    ordinal,
    point: first.mid,
    entry: first.entry,
    exit: first.exit,
    axis,
    thicknessMm: first.through,
    shape: segment.shape,
    u: segment.u,
    v: segment.v,
    bareHalf: bare,
    outerHalf: outer,
    insulationMm: Math.max(0, outer[0] - bare[0], outer[1] - bare[1]),
    bodyIds: cluster.bodyIds,
  };
}

/** Whether the snapshot of `provision` still contains the crossing: the service (outer size) lies inside the void across its axis, and the host thickness along the axis lies within the void length. */
export function covers(provision: Provision, crossing: Pick<Crossing, 'point' | 'outerHalf' | 'thicknessMm'>): boolean {
  const delta = sub3(crossing.point, provision.point);
  if (Math.abs(dot3(delta, provision.axis)) + crossing.thicknessMm / 2 > provision.sleeveLengthMm / 2 + 1e-3) return false;
  const perpendicular = sub3(delta, scale3(provision.axis, dot3(delta, provision.axis)));
  if (provision.shape === 'round') return hypot3(perpendicular) + crossing.outerHalf[0] <= provision.sizeMm[0] / 2 + 1e-3;
  const height = cross3(provision.axis, provision.uAxis);
  return (
    Math.abs(dot3(perpendicular, provision.uAxis)) + crossing.outerHalf[0] <= provision.sizeMm[0] / 2 + 1e-3 &&
    Math.abs(dot3(perpendicular, height)) + crossing.outerHalf[1] <= provision.sizeMm[1] / 2 + 1e-3
  );
}

type Matchable = Pick<Crossing, 'key' | 'sourceId' | 'hostId' | 'point' | 'outerHalf' | 'thicknessMm'>;

/**
 * Greedy nearest matching of provisions to crossings of the same service and host; a provision is matched at most once, and a frozen provision (built / realized)
 * only to a crossing its snapshot still contains.
 */
export function matchProvisions(crossings: readonly Matchable[], provisions: readonly Provision[]): Map<string, Provision> {
  const pairs = crossings.flatMap((crossing) =>
    provisions
      .filter(
        (provision) =>
          provision.sourceId === crossing.sourceId &&
          provision.hostId === crossing.hostId &&
          (!isFrozen(provision) || covers(provision, crossing)),
      )
      .map((provision) => ({ crossing, provision, distance: hypot3(sub3(crossing.point, provision.point)) })),
  );
  pairs.sort((x, y) => x.distance - y.distance || (x.crossing.key < y.crossing.key ? -1 : x.crossing.key > y.crossing.key ? 1 : 0));
  const matched = new Map<string, Provision>();
  const used = new Set<string>();
  for (const { crossing, provision } of pairs) {
    if (matched.has(crossing.key) || used.has(provision.id)) continue;
    matched.set(crossing.key, provision);
    used.add(provision.id);
  }
  return matched;
}

export interface CrossingReport {
  readonly crossings: readonly Crossing[];
  /** Provisions whose service no longer crosses their host. */
  readonly orphans: readonly Provision[];
}

/** All crossings of the document with their status, and the orphan provisions. */
export function findCrossings(doc: CadDocument, spatialIndex?: SpatialIndexPort | null): CrossingReport {
  const segments = collectServiceSegments(doc);
  const hosts = collectHosts(doc);
  const provisions = provisionsOf(getPenetrations(doc));
  if (segments.length === 0 || hosts.length === 0) return { crossings: [], orphans: provisions };
  const index = hosts.length >= CLASH_BVH_THRESHOLD ? solidIndex(hosts.map(aabb), spatialIndex) : null;
  const clusters = new Map<string, { host: Host; list: Cluster[] }>();
  for (const segment of segments) {
    for (const hostIndex of index === null ? hosts.keys() : index.nearBox(segment.box)) {
      const host = hosts[hostIndex] as Host;
      const hit = hitOf(segment, host);
      if (hit === null) continue;
      const key = `${segment.sourceId}|${host.id}`;
      const entry = clusters.get(key) ?? { host, list: [] };
      clusters.set(key, entry);
      addHit(entry.list, hit);
    }
  }
  const base = [...clusters.values()].flatMap(({ host, list }) =>
    list.map((cluster, ordinal) => ({ host, ...crossingOf(cluster, host, ordinal) })),
  );
  const matched = matchProvisions(base, provisions);
  const crossings = base.map(({ host, ...crossing }): Crossing => {
    const provision = matched.get(crossing.key);
    const open = alreadyOpen(host, crossing);
    const holeCut = provision?.realized?.kind === 'member_opening' || provision?.realized?.kind === 'grating_opening';
    const status: CrossingStatus = open
      ? 'opened'
      : provision !== undefined && provision.status !== 'rejected' && !holeCut
        ? 'provided'
        : 'unopened';
    // A grating panel or a member has no void until one is really cut: only a hole that exists NOW exempts a clash there, never an approval.
    const cuttable = host.kind === 'member' || host.kind === 'grating';
    const exempt =
      open ||
      (!cuttable &&
        provision !== undefined &&
        (provision.status === 'approved' || provision.status === 'built') &&
        covers(provision, crossing));
    return { ...crossing, status, exempt, ...(provision === undefined ? {} : { provisionId: provision.id }) };
  });
  const used = new Set([...matched.values()].map((provision) => provision.id));
  return { crossings, orphans: provisions.filter((provision) => !used.has(provision.id)) };
}
