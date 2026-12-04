/** Splitting one steel member at distances, composed from add_steel_member / update_steel_member / add_fireproofing, with its fireproofing and connection records carried over. */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { getPenetrations, withPenetrations } from '../../../systems/penetrations/model';
import { getFireproofing, recordOfHost } from '../../../plant/structures/fireproofing/model';
import { getSteelConnections, steelConnectionsOf, withSteelConnections } from './model';
import { taperedPieceDesignation } from '../../../steel/profiles';
import { closestOnAxis, endPoint, memberGeos, type MemberGeo } from './nodes';

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export interface SplitOutcome {
  readonly document: CadDocument;
  readonly pieces: readonly string[];
  readonly cutsMm: readonly number[];
  /** Pieces that got the original fireproofing (the original keeps its own record). */
  readonly fireproofed: readonly string[];
  /** Connection records re-pointed: `<connection id> -> <piece>` (member end or support). */
  readonly repointed: readonly string[];
}

/** Splits `geo` at `cuts` (mm from its start, ascending, inside the member), or the reason a composed command refused. */
export function splitMemberAt(
  doc: CadDocument,
  geo: MemberGeo,
  cuts: readonly number[],
  ctx: ExecutionContext | undefined,
): SplitOutcome | string {
  const { member } = geo;
  const points: Vec3[] = [member.start, ...cuts.map((distance) => lerp(member.start, member.end, distance / geo.length)), member.end];
  const bounds = [0, ...cuts, geo.length];
  const designation = (piece: number): string =>
    taperedPieceDesignation(geo.profile, (bounds[piece] as number) / geo.length, (bounds[piece + 1] as number) / geo.length);
  let current = doc;
  const ids: string[] = [];
  for (let index = 1; index < points.length - 1; index++) {
    const last = index === points.length - 2;
    const result = execute(
      current,
      'add_steel_member',
      {
        profile: designation(index),
        start: points[index],
        end: points[index + 1],
        role: member.role,
        roll: member.roll,
        ...(member.cardinalPoint === undefined ? {} : { cardinalPoint: member.cardinalPoint }),
        ...(member.mirror === true ? { mirror: true } : {}),
        levelId: member.levelId,
        material: member.material,
        ...(member.note === undefined ? {} : { note: member.note }),
        ...(last && member.endJoint !== undefined ? { endJoint: member.endJoint } : {}),
      },
      ctx,
    );
    const id = result.rejected === true ? undefined : result.affected[0];
    if (id === undefined) return result.summary;
    current = result.document;
    ids.push(id);
  }
  current = rebaseMemberHoles(current, member.id, [member.id, ...ids], bounds);
  const shorten = execute(
    current,
    'update_steel_member',
    {
      memberId: member.id,
      end: points[1],
      ...(geo.profile.taper === undefined ? {} : { profile: designation(0) }),
      ...(member.role === 'beam' && member.endJoint !== undefined ? { endJoint: 'pinned' } : {}),
    },
    ctx,
  );
  if (shorten.rejected === true || shorten.affected.length === 0) return shorten.summary;
  current = shorten.document;
  const fireproofed: string[] = [];
  const record = recordOfHost(getFireproofing(current), member.id);
  if (record !== undefined)
    for (const piece of ids) {
      const result = execute(
        current,
        'add_fireproofing',
        {
          memberIds: [piece],
          type: record.type,
          thicknessMm: record.thicknessMm,
          condition: record.condition,
          densityKgM3: record.densityKgM3,
          ...(record.rating === undefined ? {} : { rating: record.rating }),
          ...(record.zoneTopMm === undefined ? {} : { zoneTopMm: record.zoneTopMm }),
        },
        ctx,
      );
      if (result.rejected === true) continue;
      current = result.document;
      fireproofed.push(piece);
    }
  const pieces = [member.id, ...ids];
  const slice = getSteelConnections(current);
  const geos = memberGeos(current);
  const repointed: string[] = [];
  const updated = { ...slice.connections };
  for (const connection of steelConnectionsOf(slice)) {
    let next = connection;
    if (connection.memberId === member.id && connection.end === 'end') {
      next = { ...next, memberId: ids[ids.length - 1] as string };
      repointed.push(`${connection.id} -> ${next.memberId} (end)`);
    }
    if (connection.supportId === member.id) {
      const owner = geos.get(next.memberId);
      const point = owner === undefined ? undefined : endPoint(owner, next.end);
      const piece = point === undefined ? undefined : closestPiece(pieces, geos, point);
      if (piece !== undefined && piece !== member.id) {
        next = { ...next, supportId: piece };
        repointed.push(`${connection.id} -> ${piece} (support)`);
      }
    }
    if (next !== connection) updated[connection.id] = next;
  }
  if (repointed.length > 0) current = withSteelConnections(current, { ...slice, connections: updated });
  return { document: current, pieces, cutsMm: cuts, fireproofed, repointed };
}

/** The piece whose axis is closest to `point` (ties: the first). */
function closestPiece(pieces: readonly string[], geos: ReadonlyMap<string, MemberGeo>, point: Vec3): string | undefined {
  let best: { id: string; distance: number } | undefined;
  for (const id of pieces) {
    const geo = geos.get(id);
    if (geo === undefined) continue;
    const { distance } = closestOnAxis(geo, point);
    if (best === undefined || distance < best.distance - 1e-9) best = { id, distance };
  }
  return best?.id;
}

/**
 * Web holes of the split member move to the piece that holds them (alongMm re-based onto the piece start, the provision's host becomes the piece); a hole that straddles a cut is released
 * (the provision stays, without its cut).
 */
function rebaseMemberHoles(doc: CadDocument, memberId: string, pieces: readonly string[], bounds: readonly number[]): CadDocument {
  const slice = getPenetrations(doc);
  const updated = { ...slice.provisions };
  let changed = false;
  for (const [id, provision] of Object.entries(slice.provisions)) {
    const { realized } = provision;
    if (realized?.kind !== 'member_opening' || realized.hostId !== memberId || realized.hole === undefined) continue;
    const [low, high] = [realized.hole.alongMm - realized.hole.widthMm / 2, realized.hole.alongMm + realized.hole.widthMm / 2];
    const piece = pieces.findIndex((_, index) => low >= (bounds[index] as number) - 1e-6 && high <= (bounds[index + 1] as number) + 1e-6);
    const { realized: released, ...rest } = provision;
    void released;
    changed = true;
    updated[id] =
      piece < 0
        ? rest
        : {
            ...provision,
            hostId: pieces[piece] as string,
            realized: {
              ...realized,
              hostId: pieces[piece] as string,
              hole: { ...realized.hole, alongMm: realized.hole.alongMm - (bounds[piece] as number) },
            },
          };
  }
  return changed ? withPenetrations(doc, { ...slice, provisions: updated }) : doc;
}
