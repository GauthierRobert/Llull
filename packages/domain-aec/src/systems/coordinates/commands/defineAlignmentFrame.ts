/** `define_alignment_frame` (TR-SVC-13, FR-SVC-17): a station / offset frame along a line-and-arc alignment, or along a civil alignment. */

import { defineCommand, vec2, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { getCivil } from '../../../civil/model';
import { refuseCoordinates } from '../codes';
import { frameNameTaken } from '../frames';
import { getCoordinates, withCoordinates, type AlignmentFrame, type AlignmentSegment } from '../model';
import { segmentsLength } from '../alignmentFrame';

const segmentParam = z.union([
  z.object({ kind: z.literal('line').describe('A straight segment.'), length: z.number().describe('Length of the straight, mm (> 0).') }),
  z.object({
    kind: z.literal('arc').describe('A circular arc segment.'),
    length: z.number().describe('Arc length along the centreline, mm (> 0).'),
    radius: z.number().describe('Radius, mm (> 0).'),
    turn: z.enum(['left', 'right']).describe('Direction the alignment turns while travelling.'),
  }),
]);

const segmentError = (segment: AlignmentSegment): string | null =>
  !(segment.length > 0) || (segment.kind === 'arc' && !(segment.radius > 0)) ? 'segments need length > 0 and arcs radius > 0' : null;

/**
 * @affects systems.coordinates.alignments[new id]
 * @invariant world = point(station) + offset * right(heading), right = (sin heading, -cos heading); a station before the start station has no world position (null), after the last segment the alignment continues straight along the end tangent; round trip <= 1e-9 mm; an alignment frame never moves model geometry
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; taken name -> CRD_NAME_DUPLICATE; bad segment, or civilAlignment combined with start / azimuthDeg / segments -> CRD_FRAME_INVALID; unknown civil alignment -> CRD_ALIGNMENT_UNKNOWN
 */
export const defineAlignmentFrame = defineCommand({
  name: 'define_alignment_frame',
  description:
    'Define a station / offset frame along an alignment (tunnel chainage, road, rail). Own geometry: `start` [x, y] world mm (default [0, 0]), `startStation` (default 0, mm), `azimuthDeg` (clockwise from +Y "north", default 0) ' +
    'and optional `segments` in order: { kind "line", length } or { kind "arc", length, radius, turn "left" | "right" } (mm); after the last segment the alignment continues straight along its end tangent. ' +
    'Or `civilAlignment`: the id of a civil alignment (add_alignment), whose geometry is read live (stations outside its extent have no position). Station and offset are in mm, offset positive to the RIGHT of travel. ' +
    'Use it with coordinates_in_frame frame <name>: world points -> station / offset (null before the start), stationOffset [[station, offset, z?]] -> world. Mm documents only. Returns data.alignment { id, name, start, startStation, azimuthDeg, segments, lengthMm }.',
  params: z.object({
    name: z.string().min(1).describe('Unique frame name (unique among all frames), e.g. "TUN-1". "map" and "world" are reserved.'),
    start: vec2('World [x, y] of the start station, mm (default [0, 0]).').optional(),
    startStation: z.number().describe('Station of the start point, mm (default 0).').optional(),
    azimuthDeg: z.number().describe('Heading at the start, degrees clockwise from world +Y (default 0).').optional(),
    segments: z.array(segmentParam).max(10000).describe('Line / arc segments from the start (default none: a straight line).').optional(),
    civilAlignment: z.string().describe('Id of a civil alignment object to follow instead of start / azimuthDeg / segments.').optional(),
  }),
  run: (doc, { name, start, startStation, azimuthDeg, segments, civilAlignment }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'define_alignment_frame', code, message, [], paths);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    if (frameNameTaken(coordinates, name))
      return fail('CRD_NAME_DUPLICATE', `a frame named "${name}" exists (or the name is reserved)`, ['name']);
    const badSegment = (segments ?? []).map(segmentError).find((message) => message !== null);
    if (badSegment !== undefined && badSegment !== null) return fail('CRD_FRAME_INVALID', badSegment, ['segments']);
    let civilStart: number | undefined;
    if (civilAlignment !== undefined) {
      if (start !== undefined || azimuthDeg !== undefined || segments !== undefined || startStation !== undefined)
        return fail('CRD_FRAME_INVALID', 'civilAlignment replaces start, startStation, azimuthDeg and segments: give one or the other', [
          'civilAlignment',
        ]);
      const object = getCivil(doc).objects[civilAlignment];
      if (object === undefined || object.category !== 'alignment')
        return fail('CRD_ALIGNMENT_UNKNOWN', `no civil alignment "${civilAlignment}"`, ['civilAlignment']);
      civilStart = object.startStation;
    }
    const alignment: AlignmentFrame = {
      id: nextId('aln'),
      name,
      start: start ?? [0, 0],
      startStation: civilStart ?? startStation ?? 0,
      azimuthDeg: azimuthDeg ?? 0,
      segments: segments ?? [],
      ...(civilAlignment === undefined ? {} : { civilAlignment }),
    };
    return {
      document: withCoordinates(doc, {
        ...coordinates,
        alignments: { ...coordinates.alignments, [alignment.id]: alignment },
        alignmentOrder: [...(coordinates.alignmentOrder ?? []), alignment.id],
      }),
      summary:
        civilAlignment === undefined
          ? `Defined alignment frame ${name} (${alignment.id}): start [${alignment.start.join(', ')}] at station ${alignment.startStation}, azimuth ${alignment.azimuthDeg} deg, ${alignment.segments.length} segment(s).`
          : `Defined alignment frame ${name} (${alignment.id}) on civil alignment ${civilAlignment} from station ${alignment.startStation}.`,
      affected: [alignment.id],
      data: { alignment: { ...alignment, lengthMm: segmentsLength(alignment.segments) } },
    };
  },
});
