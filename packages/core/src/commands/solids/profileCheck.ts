/**
 * Self-intersection guard shared by every 2D -> 3D bridge command (extrude / revolve / sweep / loft profiles, region loops).
 * Cost is quadratic in the point count, so loops above `PROFILE_CHECK_MAX_POINTS` are NOT checked: the command proceeds and its summary
 * says the check was skipped (refusing a large imported outline would be worse than trusting it).
 */

import type { CadDocument, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { regionLoopsIssue, selfContactEdges } from '../../geometry/region';
import { codedRejection } from '../noop';

/** Largest loop (points) whose self-intersection is checked. */
export const PROFILE_CHECK_MAX_POINTS = 2000;

const REMEDIATION =
  'Redraw the outline as one simple closed loop (no bow-tie / figure-eight, no vertex on another edge); split it into several profiles, or use a region with holes for inner loops.';

/** Summary suffix when the loop is too large to check ('' when checked). */
export function profileCheckNote(profile: ReadonlyArray<unknown>): string {
  return profile.length > PROFILE_CHECK_MAX_POINTS
    ? `; note: self-intersection check skipped (${profile.length} points > ${PROFILE_CHECK_MAX_POINTS})`
    : '';
}

/** PROFILE_SELF_INTERSECTING rejection (paths = the two offending edges) when the closed profile crosses or touches itself, else null. */
export function rejectSelfIntersectingProfile(
  doc: CadDocument,
  command: string,
  profile: ReadonlyArray<readonly [number, number]>,
  path = 'profile',
): CommandResult | null {
  if (profile.length > PROFILE_CHECK_MAX_POINTS) return null;
  const edges = selfContactEdges(profile as Vec2[]);
  if (edges === null) return null;
  const [i, j] = edges;
  return codedRejection(
    doc,
    command,
    'PROFILE_SELF_INTERSECTING',
    `${path} crosses or touches itself between edges ${i} (points ${i}-${(i + 1) % profile.length}) and ${j} (points ${j}-${(j + 1) % profile.length}); a self-intersecting outline gives an invalid solid`,
    REMEDIATION,
    [],
    [`${path}[${i}]`, `${path}[${j}]`],
    { edges: [i, j] },
  );
}

/** PROFILE_SELF_INTERSECTING / PROFILE_LOOPS_CROSS rejection for a region's loop set (outer + holes / islands), else null; skipped above the point cap. */
export function rejectBadRegionLoops(
  doc: CadDocument,
  command: string,
  loops: ReadonlyArray<ReadonlyArray<Vec2>>,
  curved: ReadonlyArray<boolean>,
  regionId: string,
): CommandResult | null {
  if (loops.reduce((sum, loop) => sum + loop.length, 0) > PROFILE_CHECK_MAX_POINTS) return null;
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
