/**
 * Statics of the rigid-jointed designed frames (S3P-HSP-02): a box frame (two posts, a beam under and a beam over the pipe) and an I / H frame (two posts through a beam under
 * the pipe) as planar frames with hinged bases, rigid joints and the pipe load P at the mid span of the lower beam, solved by `frame2d` (the same section for every member).
 * @invariant moments need no E I (one section: they follow the stiffness ratios), the deflection needs E and I of the row; axial stress is not added (the catalogue has no area): stress = M / S
 */

import type { ResolvedDesigned } from './resolve';
import { solveFrame, type FrameMember, type FrameNode } from './frame2d';

export interface RigidMemberForces {
  readonly name: string;
  readonly maxMomentNmm: number;
  readonly axialN: number;
}

export interface RigidFrameResult {
  /** Governing bending moment over every member, N mm. */
  readonly momentNmm: number;
  /** Vertical reactions at the two bases, N. */
  readonly reactionsN: readonly [number, number];
  /** Horizontal thrust at each base, N (equal and opposite: the lower beam and the posts resist it). */
  readonly thrustN: number;
  /** Mid-span deflection of the lower beam, mm (undefined without E and I). */
  readonly deflectionMm?: number;
  readonly members: readonly RigidMemberForces[];
}

/** The solved frame for the load `loadN` on `resolved` (a box or I frame), or null for another frame or a mechanism. */
export function solveRigidFrame(resolved: ResolvedDesigned, loadN: number): RigidFrameResult | null {
  const { designed } = resolved;
  const width = designed.widthMm;
  if ((designed.frame !== 'box_frame' && designed.frame !== 'i_frame') || width === undefined) return null;
  const beam = resolved.members.find((member) => member.name === 'beam');
  const upper = resolved.members.find((member) => member.name === 'beam-top');
  const post = resolved.members.find((member) => member.name === 'post-1');
  if (beam === undefined || post === undefined) return null;
  const ground = resolved.groundMm;
  const lowerZ = beam.from[2] - ground;
  const topZ = (upper === undefined ? post.to[2] : upper.from[2]) - ground;
  const nodes: FrameNode[] = [
    { x: 0, z: 0, fix: { ux: true, uz: true } },
    { x: width, z: 0, fix: { ux: true, uz: true } },
    { x: 0, z: lowerZ },
    { x: width / 2, z: lowerZ },
    { x: width, z: lowerZ },
    { x: 0, z: topZ },
    { x: width, z: topZ },
  ];
  const { row } = resolved.section;
  const youngs = row.elasticModulusMpa ?? 1;
  const inertia = row.inertiaMm4 ?? 1;
  const ei = youngs * inertia;
  const ea = (youngs * 12 * inertia) / (resolved.depthMm * resolved.depthMm);
  const link = (from: number, to: number): FrameMember => ({ from, to, ea, ei });
  const pairs: Array<readonly [string, number, number]> = [
    ['post-1', 0, 2],
    ['post-1', 2, 5],
    ['post-2', 1, 4],
    ['post-2', 4, 6],
    ['beam', 2, 3],
    ['beam', 3, 4],
    ...(upper === undefined ? [] : ([['beam-top', 5, 6]] as Array<readonly [string, number, number]>)),
  ];
  const solution = solveFrame(
    nodes,
    pairs.map(([, from, to]) => link(from, to)),
    [{ node: 3, fx: 0, fz: -loadN }],
  );
  if (solution === null) return null;
  const perName = new Map<string, { maxMomentNmm: number; axialN: number }>();
  pairs.forEach(([name], index) => {
    const forces = solution.members[index];
    if (forces === undefined) return;
    const known = perName.get(name) ?? { maxMomentNmm: 0, axialN: 0 };
    perName.set(name, {
      maxMomentNmm: Math.max(known.maxMomentNmm, Math.abs(forces.momentFromNmm), Math.abs(forces.momentToNmm)),
      axialN: Math.abs(forces.axialN) > Math.abs(known.axialN) ? forces.axialN : known.axialN,
    });
  });
  const members = [...perName].map(([name, forces]) => ({ name, ...forces }));
  const [left, right] = [solution.reactions[0], solution.reactions[1]];
  return {
    momentNmm: Math.max(...members.map((member) => member.maxMomentNmm)),
    reactionsN: [left?.[1] ?? 0, right?.[1] ?? 0],
    thrustN: Math.abs(left?.[0] ?? 0),
    ...(row.elasticModulusMpa === undefined || row.inertiaMm4 === undefined
      ? {}
      : { deflectionMm: -(solution.displacements[3]?.[1] ?? 0) }),
    members,
  };
}
