/**
 * Self-intersection guard shared by every 2D -> 3D bridge command (extrude / revolve / sweep / loft profiles, region loops).
 * Always runs: the loop check is a sweep over edge boxes (about O(n log n)), so it is cheap up to MAX_PROFILE_POINTS.
 */

import type { CadDocument, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { SELF_TOLERANCE, regionLoopsIssue, selfContactEdges } from '../../geometry/region';
import { codedRejection } from '../noop';

const REMEDIATION =
  'Redraw the outline as one simple closed loop (no bow-tie / figure-eight, no vertex on another edge); split it into several profiles, or use a region with holes for inner loops.';

/** Points without consecutive repeats (within SELF_TOLERANCE) and without a last point equal to the first, with their original indices (the last of each run of repeats, where the real edge starts). */
export function cleaned(profile: ReadonlyArray<readonly [number, number]>): { points: Vec2[]; index: number[] } {
  const points: Vec2[] = [];
  const index: number[] = [];
  const near = (a: readonly [number, number], b: readonly [number, number]): boolean =>
    Math.abs(a[0] - b[0]) <= SELF_TOLERANCE && Math.abs(a[1] - b[1]) <= SELF_TOLERANCE;
  profile.forEach((point, i) => {
    const previous = points[points.length - 1];
    if (previous !== undefined && near(previous, point)) {
      index[index.length - 1] = i;
      return;
    }
    points.push([point[0], point[1]]);
    index.push(i);
  });
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length > 1 && first !== undefined && last !== undefined && near(first, last)) {
    points.pop();
    index.pop();
  }
  return { points, index };
}

/**
 * PROFILE_SELF_INTERSECTING rejection when the closed profile crosses or touches itself, else null. Repeated points (consecutive, or a closing
 * copy of the first) are ignored. `paths` = `<path>[i]` of the two offending edges' start points (indices of the given profile); with `ids`
 * (a drawn sketch, whose points are tessellated) the refusal names those ids instead.
 */
export function rejectSelfIntersectingProfile(
  doc: CadDocument,
  command: string,
  profile: ReadonlyArray<readonly [number, number]>,
  path = 'profile',
  ids: readonly string[] = [],
): CommandResult | null {
  const { points, index } = cleaned(profile);
  if (points.length < 3) return null;
  const edges = selfContactEdges(points);
  if (edges === null) return null;
  const [i, j] = [index[edges[0]] as number, index[edges[1]] as number];
  const where =
    ids.length > 0
      ? `${path} (tessellated edges ${i} and ${j})`
      : `${path} between edges ${i} (from point ${i}) and ${j} (from point ${j})`;
  return codedRejection(
    doc,
    command,
    'PROFILE_SELF_INTERSECTING',
    `${where} crosses or touches itself; a self-intersecting outline gives an invalid solid`,
    REMEDIATION,
    ids,
    ids.length > 0 ? [] : [`${path}[${i}]`, `${path}[${j}]`],
    { edges: [i, j] },
  );
}

/** PROFILE_SELF_INTERSECTING / PROFILE_LOOPS_CROSS rejection for a region's loop set (outer + holes / islands), else null. */
export function rejectBadRegionLoops(
  doc: CadDocument,
  command: string,
  loops: ReadonlyArray<ReadonlyArray<Vec2>>,
  curved: ReadonlyArray<boolean>,
  regionId: string,
): CommandResult | null {
  const issue = regionLoopsIssue(loops as Vec2[][], curved);
  if (issue === null || issue.code === 'REGION_DEGENERATE_LOOP') return null;
  const own = issue.code === 'REGION_SELF_INTERSECTING';
  const what = own ? 'crosses or touches itself' : 'crosses or touches another loop (holes must not cross the outer loop or each other)';
  return codedRejection(
    doc,
    command,
    own ? 'PROFILE_SELF_INTERSECTING' : 'PROFILE_LOOPS_CROSS',
    `region "${regionId}" loop ${issue.index} ${what}`,
    REMEDIATION,
    [regionId],
    [`loops[${issue.index}]`],
  );
}
