/** `from: { run, at }` of route_containment: the point at distance `at` (mm, corner to corner from the host start) on a straight body of another run, and the checks a tee needs. */

import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
import { angleBetweenDeg, legVector, unitVector, type Compass } from '../../shared/linearRoute';
import type { ContainmentRun, ElectricalSlice } from '../model';
import { sectionOf } from './entities';
import { runGeometry } from './runGeometry';

/** A branch may leave the host at any angle between these (degrees): less is parallel to the host. */
const MIN_BRANCH_ANGLE_DEG = 1;

export interface HostStart {
  readonly point: Vec3;
  readonly host: ContainmentRun;
  /** Unit direction of the host leg at the point. */
  readonly hostDirection: Vec3;
  /** Index of the host leg the point lies on. */
  readonly leg: number;
}

/** The host point at `atMm`, or why the run cannot be started there. */
export function hostStart(electrical: ElectricalSlice, runId: string, atMm: number): HostStart | string {
  const host = electrical.runs[runId];
  const spec = host === undefined ? undefined : electrical.specs[host.specId];
  if (host === undefined || spec === undefined) return `no run ${runId} to start on`;
  if (host.barriers.length > 0) return `run ${runId} has barriers: a branch joins a partitioned run only through cable drops`;
  const geometry = runGeometry(host, spec);
  if (!geometry.ok) return `run ${runId} does not derive: ${geometry.reason}`;
  if (!(atMm > 0)) return 'at must be a distance > 0 from the host start';
  let walked = 0;
  for (const segment of geometry.segments) {
    if (atMm <= walked + segment.lengthMm) {
      const along = atMm - walked;
      const direction = unitVector(sub3(segment.to, segment.from));
      const [bodyStart, bodyEnd] = [
        Math.sqrt(distanceSq(segment.from, segment.bodyFrom)),
        segment.lengthMm - Math.sqrt(distanceSq(segment.bodyTo, segment.to)),
      ];
      const margin = (sectionOf(host, spec, segment.leg)?.size[0] ?? 0) / 2;
      if (along < bodyStart + margin || along > bodyEnd - margin)
        return `distance ${atMm} falls on a bend or reducer of run ${runId} (straight body from ${+(walked + bodyStart + margin).toFixed(1)} to ${+(walked + bodyEnd - margin).toFixed(1)} mm): move it along the straight`;
      return { point: add3(segment.from, scale3(direction, along)), host, hostDirection: direction, leg: segment.leg };
    }
    walked += segment.lengthMm;
  }
  return `distance ${atMm} is beyond the end of run ${runId} (${+walked.toFixed(1)} mm)`;
}

const distanceSq = (a: Vec3, b: Vec3): number =>
  (a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]);

/** Why a branch of `first` direction / class / type cannot join `start.host`, or null. */
export function branchProblem(
  start: HostStart,
  first: Compass | Vec3,
  run: Pick<ContainmentRun, 'type' | 'classes' | 'barriers'>,
): string | null {
  const { host } = start;
  if ((host.type === 'conduit') !== (run.type === 'conduit')) return `a ${run.type} cannot branch from ${host.type} run ${host.id}`;
  if (run.barriers.length > 0 || run.classes[0] !== host.classes[0])
    return `a branch needs one class equal to the host's (${host.classes[0] ?? '?'}): only equal classes share containment`;
  const angle = angleBetweenDeg(legVector(first), start.hostDirection);
  return angle < MIN_BRANCH_ANGLE_DEG || angle > 180 - MIN_BRANCH_ANGLE_DEG ? `the branch leaves parallel to host run ${host.id}` : null;
}
