/** `auto_route_lines` / `route_lines_order` inputs read in a coordinate frame: each line and branch converted to world once, before routing (S3P-CRD-02). */

import type { Vec3 } from '@core/model/vectors';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import type { Compass } from '@aec/systems/shared/linearRoute';
import type { RouteRequest } from '../autoRoute/problem';
import type { RouteBasis } from '../../../systems/coordinates/routeFrame';
import { frameBasis, frameRequest, frameSettings, pointIn } from './frameInputs';
import { framePipeParams } from './routeFrame';

type LineLike = RouteRequest & { readonly frame?: string | undefined };
type At = { point: readonly number[] } | { leg: number; distance: number } | { nearTo: readonly number[] };
interface BranchLike {
  readonly at: At;
  readonly to?: object | undefined;
  readonly legs?: readonly { readonly direction: Compass | readonly number[] }[] | undefined;
  readonly via?: readonly (readonly number[])[] | undefined;
  readonly frame?: string | undefined;
}

/** What was read in a frame: the line (or branch line) id and the frame. */
/** `lineId` of the use that is the `common` settings. */
const COMMON = '(common)';

interface FrameUse {
  readonly lineId: string;
  readonly frame: string;
  readonly source: 'explicit' | 'active';
}

const fail = (doc: CadDocument, command: string, reason: string, path: string): CommandResult =>
  refuse(doc, command, 'RTE_FRAME_UNSUPPORTED', reason, [], [path]);

function atIn(basis: RouteBasis, at: At): At | string {
  if ('leg' in at) return at;
  const key = 'point' in at ? 'point' : 'nearTo';
  const world = pointIn(basis, 'point' in at ? at.point : at.nearTo);
  return typeof world === 'string' ? world : ({ [key]: world } as unknown as At);
}

/**
 * The lines with the `common` settings merged under each line's own, every point read in a frame converted to world, and no `frame` left. The common
 * settings (keepOutBoxes, preferElevations) are read in `common.frame` (else the active frame), once; a line's own points in its `frame` (else `common.frame`,
 * else the active frame). A refusal result when a frame cannot carry them.
 */
export function worldLines<L extends LineLike>(
  doc: CadDocument,
  command: string,
  lines: readonly L[],
  common: Partial<LineLike> | undefined,
): { readonly lines: L[]; readonly uses: FrameUse[] } | CommandResult {
  const uses: FrameUse[] = [];
  let shared: Partial<LineLike> = { ...common };
  const needsFrame = common?.keepOutBoxes !== undefined || common?.preferElevations !== undefined;
  const sharedFraming = needsFrame ? frameBasis(doc, command, common?.frame, 'common.frame') : { basis: null };
  if ('document' in sharedFraming) return sharedFraming;
  if (sharedFraming.basis !== null) {
    const world = frameSettings(sharedFraming.basis, shared);
    if (typeof world === 'string') return fail(doc, command, world, 'common');
    shared = world;
    uses.push({ lineId: COMMON, frame: sharedFraming.basis.name, source: sharedFraming.basis.source });
  }
  const out: L[] = [];
  for (const [index, line] of lines.entries()) {
    const explicit = line.frame ?? common?.frame;
    const framing = frameBasis(doc, command, explicit, line.frame === undefined ? 'common.frame' : `lines.${index}.frame`);
    if ('document' in framing) return framing;
    const { frame: dropped, ...own } = line;
    void dropped;
    let ownWorld: Omit<L, 'frame'> = own;
    if (framing.basis !== null) {
      const world = frameRequest(framing.basis, own as unknown as RouteRequest);
      if (typeof world === 'string') return fail(doc, command, world, `lines.${index}`);
      ownWorld = world as unknown as Omit<L, 'frame'>;
      uses.push({ lineId: line.lineId, frame: framing.basis.name, source: framing.basis.source });
    }
    const { frame: unused, ...settings } = shared;
    void unused;
    out.push({ ...settings, ...Object.fromEntries(Object.entries(ownWorld).filter(([, value]) => value !== undefined)) } as unknown as L);
  }
  return { lines: out, uses };
}

/** The branches with `at` points / `nearTo`, `to`, `legs` and `via` read in the frame of the branch (its `frame`, else `common.frame`, else the active frame) converted to world. */
export function worldBranches<B extends BranchLike & { readonly lineId: string }>(
  doc: CadDocument,
  command: string,
  branches: readonly B[],
  commonFrame: string | undefined,
): { readonly branches: B[]; readonly uses: FrameUse[] } | CommandResult {
  const out: B[] = [];
  const uses: FrameUse[] = [];
  for (const [index, branch] of branches.entries()) {
    const framing = frameBasis(
      doc,
      command,
      branch.frame ?? commonFrame,
      branch.frame === undefined ? 'common.frame' : `branches.${index}.frame`,
    );
    if ('document' in framing) return framing;
    const { frame: dropped, ...rest } = branch;
    void dropped;
    const { basis } = framing;
    if (basis === null) {
      out.push(rest as unknown as B);
      continue;
    }
    const path = framePipeParams(basis, { to: branch.to, legs: branch.legs, via: branch.via });
    if (typeof path === 'string') return fail(doc, command, path, `branches.${index}`);
    const at = atIn(basis, branch.at);
    if (typeof at === 'string') return fail(doc, command, `at: ${at}`, `branches.${index}.at`);
    out.push({
      ...rest,
      at,
      ...(path.to === undefined ? {} : { to: path.to }),
      ...(path.legs === undefined ? {} : { legs: path.legs }),
      ...(path.via === undefined ? {} : { via: path.via as Vec3[] }),
    } as unknown as B);
    uses.push({ lineId: branch.lineId, frame: basis.name, source: basis.source });
  }
  return { branches: out, uses };
}

/** Summary sentence and data of the frames used; empty without any. */
export function usesNote(uses: readonly FrameUse[]): string {
  const names = [...new Set(uses.map((use) => `${use.frame}${use.source === 'active' ? ' (the active system)' : ''}`))];
  return names.length === 0
    ? ''
    : ` Inputs read in frame ${names.join(', ')}; points are converted to world, lengths stay mm, results are world.`;
}
