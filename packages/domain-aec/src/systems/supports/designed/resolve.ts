/**
 * A designed support as it is now (S3P-HSP-04): the pipe at its station, the catalogue section, the plane the posts stand on and the steel members built from them:
 * posts from the plane up to the underside of the beam / arm, and the beam (goal post, T post) or arm (cantilever) whose top is the underside of the pipe. Nothing is stored:
 * a moved pipe or plane re-derives every length.
 * @invariant pure; mm; members are straight boxes of the section (depth = row heightMm, width = depth); the pipe must be on a horizontal leg
 */

import { own } from '../../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { pipeAt, type PipeAt } from '../pipeData';
import { referenceLevel } from '../reference';
import { catalogRows } from '../resolveTrapeze';
import type { CatalogRow } from '../strut';
import type { DesignedSupport } from '../model';
import { getPiping } from '../../../plant/piping/model';

/** Section depth drawn when the row has no `heightMm`, mm (display proportion). */
export const DEFAULT_SECTION_MM = 100;

export interface DesignedMember {
  readonly role: 'post' | 'beam' | 'arm';
  /** `post-1`, `post-2`, `beam`, `arm`. */
  readonly name: string;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMm: number;
}

export interface ResolvedDesigned {
  readonly ok: true;
  readonly designed: DesignedSupport;
  readonly section: CatalogRow;
  readonly pipe: PipeAt;
  /** Unit horizontal direction across the run (to the left of its direction of travel). */
  readonly across: readonly [number, number];
  readonly members: readonly DesignedMember[];
  readonly groundMm: number;
  readonly groundLabel: string;
  /** Underside of the pipe = top of the beam / arm, and underside of the beam / arm, mm. */
  readonly topMm: number;
  readonly bottomMm: number;
  readonly depthMm: number;
  /** Length of the posts, mm. */
  readonly postLengthMm: number;
  /** Lever arm of the pipe load on the frame (goal post: a quarter of the beam; T post: the eccentricity; cantilever: the arm) and the span the deflection limit is measured over, mm. */
  readonly reach: { readonly momentArmMm: number; readonly spanMm: number };
}

export interface UnresolvedDesigned {
  readonly ok: false;
  readonly designed: DesignedSupport;
  readonly code: 'HSP_LINE_UNKNOWN' | 'HSP_DESIGNED_SECTION' | 'HSP_DESIGNED_GEOMETRY' | 'HSP_REFERENCE_UNKNOWN' | 'HSP_REFERENCE_SIDE';
  readonly reason: string;
}

const fail = (designed: DesignedSupport, code: UnresolvedDesigned['code'], reason: string): UnresolvedDesigned => ({
  ok: false,
  designed,
  code,
  reason,
});

const lengthOf = (a: Vec3, b: Vec3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
const at = (xy: readonly [number, number], z: number): Vec3 => [xy[0], xy[1], z];

/** The designed support as it is in `doc`. */
export function resolveDesigned(doc: CadDocument, designed: DesignedSupport): ResolvedDesigned | UnresolvedDesigned {
  const run = own(getPiping(doc).runs, designed.runId);
  if (run === undefined) return fail(designed, 'HSP_LINE_UNKNOWN', `no pipe run ${designed.runId}`);
  const pipe = pipeAt(doc, run, designed.alongMm);
  if (typeof pipe === 'string') return fail(designed, 'HSP_LINE_UNKNOWN', pipe);
  if (!pipe.horizontal)
    return fail(designed, 'HSP_DESIGNED_GEOMETRY', `run ${designed.runId} is not on a horizontal leg at ${designed.alongMm} mm`);
  const section = catalogRows(doc, designed.section)[0];
  if (section === undefined) return fail(designed, 'HSP_DESIGNED_SECTION', `no catalogue row of section type ${designed.section}`);
  const size = designed.frame === 'cantilever' ? designed.armMm : designed.widthMm;
  if (size === undefined)
    return fail(designed, 'HSP_DESIGNED_GEOMETRY', `${designed.frame} needs ${designed.frame === 'cantilever' ? 'armMm' : 'widthMm'}`);
  const level = referenceLevel(doc, designed.base, false, pipe.point);
  if (typeof level === 'string') return fail(designed, 'HSP_REFERENCE_UNKNOWN', level);
  const depthMm = section.row.heightMm ?? DEFAULT_SECTION_MM;
  const topMm = pipe.point[2] - pipe.odMm / 2 - pipe.insulationMm;
  const bottomMm = topMm - depthMm;
  const postLength = bottomMm - level.levelMm;
  if (!(postLength > 0))
    return fail(
      designed,
      'HSP_REFERENCE_SIDE',
      `the posts do not fit between ${level.label} (EL ${+level.levelMm.toFixed(3)}) and the beam underside (EL ${+bottomMm.toFixed(3)})`,
    );
  const across: [number, number] = [-pipe.direction[1], pipe.direction[0]];
  const centre = [pipe.point[0], pipe.point[1]] as const;
  const shift = (offset: number): [number, number] => [centre[0] + across[0] * offset, centre[1] + across[1] * offset];
  const beamZ = (topMm + bottomMm) / 2;
  const post = (name: string, xy: readonly [number, number]): DesignedMember => ({
    role: 'post',
    name,
    from: at(xy, level.levelMm),
    to: at(xy, bottomMm),
    lengthMm: postLength,
  });
  const horizontalAt = (
    role: 'beam' | 'arm',
    name: string,
    a: readonly [number, number],
    b: readonly [number, number],
    z: number,
  ): DesignedMember => ({ role, name, from: at(a, z), to: at(b, z), lengthMm: lengthOf(at(a, z), at(b, z)) });
  const horizontal = (role: 'beam' | 'arm', name: string, a: readonly [number, number], b: readonly [number, number]): DesignedMember =>
    horizontalAt(role, name, a, b, beamZ);
  let members: DesignedMember[];
  let reach: ResolvedDesigned['reach'];
  if (designed.frame === 'goal_post') {
    const half = size / 2;
    reach = { momentArmMm: size / 4, spanMm: size };
    members = [post('post-1', shift(-half)), post('post-2', shift(half)), horizontal('beam', 'beam', shift(-half), shift(half))];
  } else if (designed.frame === 't_post') {
    const [half, eccentric] = [size / 2, designed.eccentricityMm ?? 0];
    reach = { momentArmMm: Math.abs(eccentric), spanMm: 2 * Math.abs(eccentric) };
    if (Math.abs(eccentric) > half)
      return fail(designed, 'HSP_DESIGNED_GEOMETRY', `the pipe is ${eccentric} mm off the post, beyond the beam half length ${half} mm`);
    const postXy = shift(-eccentric);
    members = [post('post-1', postXy), horizontal('beam', 'beam', shift(-eccentric - half), shift(-eccentric + half))];
  } else if (designed.frame === 'box_frame' || designed.frame === 'i_frame') {
    const half = size / 2;
    const clear = pipe.odMm + 2 * pipe.insulationMm;
    reach = { momentArmMm: size / 4, spanMm: size };
    if (designed.frame === 'box_frame') {
      if (designed.heightMm === undefined) return fail(designed, 'HSP_DESIGNED_GEOMETRY', 'box_frame needs heightMm');
      if (designed.heightMm < clear)
        return fail(
          designed,
          'HSP_DESIGNED_GEOMETRY',
          `the box frame is ${designed.heightMm} mm high between its beams: the pipe with insulation needs ${+clear.toFixed(3)} mm`,
        );
      const upperBottom = topMm + designed.heightMm;
      const upperZ = upperBottom + depthMm / 2;
      const upperPost = upperBottom - level.levelMm;
      const posts = [post('post-1', shift(-half)), post('post-2', shift(half))].map((member) => ({
        ...member,
        to: at([member.to[0], member.to[1]], upperBottom),
        lengthMm: upperPost,
      }));
      members = [
        ...posts,
        horizontal('beam', 'beam', shift(-half), shift(half)),
        horizontalAt('beam', 'beam-top', shift(-half), shift(half), upperZ),
      ];
    } else {
      if (designed.guideHeightMm === undefined) return fail(designed, 'HSP_DESIGNED_GEOMETRY', 'i_frame needs guideHeightMm');
      const postTop = topMm + designed.guideHeightMm;
      const posts = [post('post-1', shift(-half)), post('post-2', shift(half))].map((member) => ({
        ...member,
        to: at([member.to[0], member.to[1]], postTop),
        lengthMm: postTop - level.levelMm,
      }));
      members = [...posts, horizontal('beam', 'beam', shift(-half), shift(half))];
    }
  } else {
    const offset = (designed.side === 'right' ? -1 : 1) * size;
    reach = { momentArmMm: size, spanMm: 2 * size };
    members = [post('post-1', shift(offset)), horizontal('arm', 'arm', shift(offset), shift(0))];
  }
  return {
    ok: true,
    designed,
    section,
    pipe,
    across,
    members,
    groundMm: level.levelMm,
    groundLabel: level.label,
    topMm,
    bottomMm,
    depthMm,
    postLengthMm: postLength,
    reach,
  };
}
