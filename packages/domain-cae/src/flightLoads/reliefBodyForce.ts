/**
 * Body force of a free-body case as the deck writes it, read back by the 14 FLL post-solve reaction check: the field at a point, the part
 * density (printed parts count density x densityRatio, FLL-D23), the gross load scales the reaction gate is relative to, and the moment
 * mismatch the deck's centroid lumping of the rotation terms makes (FLL-D2).
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, dot3, hypot3, scale3, sub3 } from '@lib/vec3';
import type { DeckContext } from '../decks/context';
import type { LoadAccumulator } from '../decks/mechanical';
import { significantRotation } from '../decks/inertialBodyForce';
import { densityToAnalysis } from '../decks/units';
import { isPrintedRefusal, printedProperties } from './print/properties';
import { bodyForceShares } from './tetShares';

const ZERO: Vec3 = [0, 0, 0];

/** The part of the field the deck lumps at element centroids: the uniform field minus alpha x (p - O) (one GRAV line per element). */
export function lumpedFieldAt(acc: LoadAccumulator, point: Vec3): Vec3 {
  const uniform = (axis: number): number => acc.gravity[axis] ?? 0;
  let field: Vec3 = [uniform(0), uniform(1), uniform(2)];
  for (const { alpha, point: origin } of acc.angular) field = sub3(field, cross3(alpha, sub3(point, origin)));
  return field;
}

/** The CENTRIF part of the field at `point`: omega^2 times the distance off the axis (CalculiX integrates it itself). */
export function centrifugalAt(acc: LoadAccumulator, point: Vec3): Vec3 {
  let field: Vec3 = ZERO;
  for (const { omegaSquared, point: onAxis, axis } of acc.centrifugal) {
    const r = sub3(point, onAxis);
    field = add3(field, scale3(sub3(r, scale3(axis, dot3(r, axis))), omegaSquared));
  }
  return field;
}

/** Body-force field (acceleration) the deck applies at `point`. */
const fieldAt = (acc: LoadAccumulator, point: Vec3): Vec3 => add3(lumpedFieldAt(acc, point), centrifugalAt(acc, point));

/** `acc` with the rotation terms the deck actually writes (NEGLIGIBLE_ROTATION filter of inertialDloadLines; the first CENTRIF only). */
export function deckBody(ctx: DeckContext, acc: LoadAccumulator): LoadAccumulator {
  const { angular, centrifugal } = significantRotation(ctx, acc.gravity, { angular: acc.angular, centrifugal: acc.centrifugal });
  return { ...acc, angular: [...angular], centrifugal: centrifugal === undefined ? [] : [centrifugal] };
}

/** Density the deck writes for part `entityId` (analysis units, a printed part x its density ratio), or null without a material. */
export function partDensity(ctx: DeckContext, entityId: string): number | null {
  const material = ctx.materialOf(entityId);
  if (material === null) return null;
  const print = Object.hasOwn(ctx.analysis.printed ?? {}, entityId) ? ctx.analysis.printed?.[entityId] : undefined;
  const printed = print === undefined ? null : printedProperties(ctx.doc, entityId, print);
  const ratio = printed === null || isPrintedRefusal(printed) ? 1 : printed.part.densityRatio;
  return densityToAnalysis(material.density, ctx.doc.units, ctx.unitSystem) * ratio;
}

/** Gross body load of a case (the gate scales) and the lumping allowance of its rotation terms, analysis units. */
export interface BodyLoadScales {
  /** Sum over the elements of density x |field at the centroid| x volume. */
  readonly force: number;
  /** The same with the arm: sum of density x volume x |(centroid - centre of mass) x field|. */
  readonly moment: number;
  /** - sum of density x (I_e alpha + omega^2 (S_e a) x a), signed: the moment about the centre the deck's centroid lumping of the rotation terms makes the supports carry (zero for a uniform field). */
  readonly lumping: Vec3;
}

type Matrix3 = readonly [Vec3, Vec3, Vec3];

/** Second moment S = integral of d d^T over a tetrahedron of corners `corners` about its centroid, as a symmetric 3 x 3 (rows). */
function secondMoment(corners: readonly Vec3[], volume: number): Matrix3 {
  const centroid = scale3(corners.reduce<Vec3>(add3, ZERO), 1 / corners.length);
  const weight = volume / 20;
  return corners.reduce<Matrix3>(
    (sum, corner) => {
      const d = sub3(corner, centroid);
      return [add3(sum[0], scale3(d, d[0] * weight)), add3(sum[1], scale3(d, d[1] * weight)), add3(sum[2], scale3(d, d[2] * weight))];
    },
    [ZERO, ZERO, ZERO],
  );
}

const apply = (S: Matrix3, v: Vec3): Vec3 => [dot3(S[0], v), dot3(S[1], v), dot3(S[2], v)];

/**
 * Gross load scales of `acc` over every solid element of the mesh the shares are known for, and the lumping allowance about `centre`.
 * @invariant a sum of magnitudes, so a case whose net load is zero (a spin about the centre of mass, no mounts) still has a scale
 * @invariant lumping = - sum density x (I_e alpha + omega^2 (S_e a) x a), I_e = tr(S_e) 1 - S_e of the element corners: minus (the exact integral of d x f minus the lumped one) = the moment the supports carry (measured: ccx reaction = lumping, to 4 digits); the omega term only on C3D4
 */
export function bodyLoadScales(
  ctx: DeckContext,
  acc: LoadAccumulator,
  coordinates: ReadonlyMap<number, Vec3>,
  centre: Vec3,
): BodyLoadScales {
  let [force, moment] = [0, 0];
  let lumping: Vec3 = ZERO;
  for (const block of ctx.mesh.blocks) {
    const density = partDensity(ctx, block.entityId);
    if (density === null) continue;
    for (const element of block.elements) {
      const nodes = element.slice(1).map((id) => coordinates.get(id) ?? ZERO);
      const shares = bodyForceShares(block.type, nodes);
      if (shares === null) continue;
      const volume = shares.reduce((sum, share) => sum + share, 0);
      const centroid = scale3(nodes.reduce<Vec3>(add3, ZERO), 1 / nodes.length);
      const field = fieldAt(acc, centroid);
      force += density * volume * hypot3(field);
      moment += density * volume * hypot3(cross3(sub3(centroid, centre), field));
      if (acc.angular.length === 0 && acc.centrifugal.length === 0) continue;
      const S = secondMoment(nodes.slice(0, 4), volume);
      const trace = S[0][0] + S[1][1] + S[2][2];
      for (const { alpha } of acc.angular) lumping = sub3(lumping, scale3(sub3(scale3(alpha, trace), apply(S, alpha)), density));
      // CENTRIF is integrated by ccx itself: lumped at the centroid only by the one-point C3D4 rule, exact on a straight C3D10
      if (block.type === 'C3D4')
        for (const { omegaSquared, axis } of acc.centrifugal)
          lumping = sub3(lumping, scale3(cross3(apply(S, axis), axis), density * omegaSquared));
    }
  }
  return { force, moment, lumping };
}
