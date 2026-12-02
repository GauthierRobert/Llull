/** `split_member` / `split_members_at_nodes` (FR-S3P-48, S3P-STR-15): split steel members at distances and / or at the nodes where other members frame into them. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { refuseConnections } from './codes';
import { closestOnAxis, halfExtentAlong, memberGeos, type MemberGeo } from './nodes';
import { splitMemberAt, type SplitOutcome } from './splitCore';
import type { Vec3 } from '@core/model/vectors';

/** Distances (mm from the start) where another member's END touches the interior of `geo` within `tolerance`. */
function nodeDistances(geos: ReadonlyMap<string, MemberGeo>, geo: MemberGeo, tolerance: number): number[] {
  const found: number[] = [];
  for (const other of geos.values()) {
    if (other.id === geo.id) continue;
    for (const point of [other.start, other.end]) {
      const hit = closestOnAxis(geo, point);
      const along = hit.t * geo.length;
      const direction: Vec3 =
        hit.distance > 1e-9
          ? [(point[0] - hit.point[0]) / hit.distance, (point[1] - hit.point[1]) / hit.distance, (point[2] - hit.point[2]) / hit.distance]
          : [0, 0, 1];
      if (hit.distance - halfExtentAlong(geo, direction) <= tolerance && along > tolerance && along < geo.length - tolerance)
        found.push(along);
    }
  }
  return found;
}

/** Valid, ascending, 1 mm-separated cut distances inside the member. */
const cleanCuts = (geo: MemberGeo, raw: readonly number[]): number[] =>
  raw
    .filter((distance) => distance > 0 && distance < geo.length)
    .sort((a, b) => a - b)
    .filter((distance, index, all) => index === 0 || distance - (all[index - 1] as number) >= 1);

const fireproofNote = (outcome: SplitOutcome): string =>
  outcome.fireproofed.length > 0 ? `; fireproofing carried to ${outcome.fireproofed.join(', ')}` : '';
const repointNote = (outcome: SplitOutcome): string =>
  outcome.repointed.length > 0 ? `; connection records re-pointed: ${outcome.repointed.join(', ')}` : '';

/**
 * @affects building: the member keeps its id and the first piece, new members continue it (same section, role, roll, grade, note); its fireproofing record is repeated on the new pieces (those inside the zone); plant.steelConnections records at the old end move to the last piece and records supported by it point at the piece that contains their node
 * @invariant pieces are collinear and cover the original axis; the end joint of a beam and the base fixity of a column stay at their original end; distances closer than 1 mm collapse; composed from add_steel_member, update_steel_member and add_fireproofing
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no valid split point -> SCN_SPLIT_INVALID; a composed command refused -> SCN_MOVE_REFUSED
 */
export const splitMember = defineCommand({
  name: 'split_member',
  description:
    'Split a steel member into collinear pieces: at `at` (distances in mm from its start, 0 < d < length) and / or, with atNodes, at every node where another member END touches its axis (within toleranceMm, default 25, not within that of its ends). ' +
    "The original keeps its id and the first piece; each further piece is a new member with the same section, role, roll, grade and note. A beam's end joint and a column's base fixity stay with the end they belong to; the fireproofing of the original is repeated on the new pieces (inside its zone); connection records at the old end move to the last piece and records supported by the member point at the piece that holds their node. " +
    'To split many members by rule use split_members_at_nodes. Mm documents only.',
  params: z.object({
    memberId: z.string().describe('Steel member id.'),
    at: z.array(z.number().finite()).max(1000).describe('Split distances from the member start, mm.').optional(),
    atNodes: z.boolean().describe('Also split where other members end on this member. Default false.').optional(),
    toleranceMm: z.number().finite().min(0).max(1000).describe('Node tolerance, mm. Default 25.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'split_member', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const geos = memberGeos(doc);
    const geo = geos.get(params.memberId);
    if (geo === undefined) return fail('SCN_MEMBER_UNKNOWN', `no steel member ${params.memberId}`, [params.memberId], ['memberId']);
    const cuts = cleanCuts(geo, [
      ...(params.at ?? []),
      ...(params.atNodes === true ? nodeDistances(geos, geo, params.toleranceMm ?? 25) : []),
    ]);
    if (cuts.length === 0) return fail('SCN_SPLIT_INVALID', 'no split distance inside the member', [params.memberId], ['at']);
    const outcome = splitMemberAt(doc, geo, cuts, ctx);
    if (typeof outcome === 'string') return fail('SCN_MOVE_REFUSED', outcome, [params.memberId]);
    return {
      document: outcome.document,
      summary: `Split ${geo.member.role} ${geo.member.mark} (${params.memberId}) into ${outcome.pieces.length} piece(s) at ${cuts.map((distance) => `${Math.round(distance * 1000) / 1000}`).join(', ')} mm: ${outcome.pieces.join(', ')}${fireproofNote(outcome)}${repointNote(outcome)}.`,
      affected: [...outcome.pieces],
      data: { pieces: outcome.pieces, cutsMm: cuts, fireproofed: outcome.fireproofed, repointed: outcome.repointed },
    };
  },
});

/**
 * @affects building and plant.steelConnections / fireproofing as split_member, for every selected member that has other members ending on it
 * @invariant members are processed in id order, each against the document the previous splits produced; members with no node are left; all-or-nothing is NOT applied: a refused member is listed and the others stay split
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown member -> SCN_MEMBER_UNKNOWN; no member has a node -> SCN_SPLIT_INVALID
 */
export const splitMembersAtNodes = defineCommand({
  name: 'split_members_at_nodes',
  description:
    'Split by rule: split every steel member of the selection (memberIds, default every member) at the nodes where other members END on its axis (within toleranceMm, default 25, never within that of its own ends), as split_member atNodes does for one member: ' +
    'the original keeps its id and first piece, fireproofing and connection records are carried over. Members without a node are left alone; a member whose split a composed command refuses is listed in data.refused and the others still apply. Mm documents only.',
  params: z.object({
    memberIds: z.array(z.string()).max(10000).describe('Steel member ids to split. Default: every steel member.').optional(),
    toleranceMm: z.number().finite().min(0).max(1000).describe('Node tolerance, mm. Default 25.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'split_members_at_nodes', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const first = memberGeos(doc);
    const unknown = (params.memberIds ?? []).filter((id) => !first.has(id));
    if (unknown.length > 0) return fail('SCN_MEMBER_UNKNOWN', `no steel member ${unknown.join(', ')}`, unknown, ['memberIds']);
    const tolerance = params.toleranceMm ?? 25;
    const selected = [...new Set(params.memberIds ?? [...first.keys()])].sort();
    let current: CadDocument = doc;
    const split: Array<{ memberId: string; pieces: readonly string[]; cutsMm: readonly number[] }> = [];
    const refused: string[] = [];
    for (const id of selected) {
      const geos = memberGeos(current);
      const geo = geos.get(id);
      if (geo === undefined) continue;
      const cuts = cleanCuts(geo, nodeDistances(geos, geo, tolerance));
      if (cuts.length === 0) continue;
      const outcome = splitMemberAt(current, geo, cuts, ctx);
      if (typeof outcome === 'string') {
        refused.push(`${id}: ${outcome}`);
        continue;
      }
      current = outcome.document;
      split.push({ memberId: id, pieces: outcome.pieces, cutsMm: outcome.cutsMm });
    }
    if (split.length === 0)
      return fail(
        'SCN_SPLIT_INVALID',
        refused.length > 0 ? refused.join('; ') : 'no selected member has another member ending on it',
        selected,
        ['memberIds'],
      );
    return {
      document: current,
      summary: `Split ${split.length} member(s) at nodes: ${split.map((entry) => `${entry.memberId} into ${entry.pieces.join(', ')}`).join('; ')}${refused.length > 0 ? `; refused: ${refused.join('; ')}` : ''}.`,
      affected: split.flatMap((entry) => entry.pieces),
      data: { split, refused },
    };
  },
});
