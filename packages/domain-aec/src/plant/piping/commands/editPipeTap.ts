import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed } from '@core/commands/noop';
import type { Vec3 } from '@core/model/vectors';
import type { PipeTap, TieInPoint } from '@aec/plant/types';
import { add3, scale3 } from '@lib/vec3';
import { getPiping, refuse, withPiping } from '../model';
import { describeHost, hostOf, onSchema } from '../tap/tapHost';
import { isSurface, tapSurface } from '../tap/tapSurface';
import { MAX_TAP_ID_LENGTH, MAX_TAP_STUB_MM, TAP_PURPOSES } from '../tap/tapBounds';
import { END_TYPES } from './tieIn';

/** The ids of the runs that start or end at tie-in `tieInId`. */
function runsAt(doc: Parameters<typeof getPiping>[0], tieInId: string): string[] {
  const piping = getPiping(doc);
  return piping.runOrder.filter((id) => {
    const run = piping.runs[id];
    return [run?.start.ref, run?.end.ref].some((ref) => ref?.kind === 'tieIn' && ref.id === tieInId);
  });
}

/**
 * @affects replaces 1 tap tie-in point in plant.piping (same id), moved to where its host surface is now (or the new host)
 * @invariant a call that changes nothing (same host surface, same fields) changes nothing and affects nothing; the id and the tag stay unless given; a tap a run starts or ends at is not moved
 * @failure unknown tap / a tie-in that is not a tap -> RTE_TAP_UNKNOWN; a run uses it -> RTE_PORT_IN_USE; host unknown / unsuitable -> RTE_TAP_HOST_UNKNOWN / RTE_TAP_HOST_INVALID; tag in use -> RTE_DUPLICATE_TAG
 */
export const updatePipeTap = defineCommand({
  name: 'update_pipe_tap',
  description:
    'Re-seat or edit a tap made by add_pipe_tap: with no other field it re-resolves the stored host and moves the port to where the host surface is NOW (this clears RTE_TAP_STALE after the host moved or was re-routed); ' +
    '`on` puts it on another host (this clears RTE_TAP_HOST_MISSING); dn, endType, purpose, stubMm, rating, facing and tag change those fields. A tap that a run starts or ends at is refused (RTE_PORT_IN_USE): delete_pipe_run the runs first. ' +
    'Returns data = { tapId, tag, host, surfacePoint, position, direction, dn, endType }; affected = [tapId], or [] when nothing changed.',
  params: z.object({
    tapId: z.string().min(1).max(MAX_TAP_ID_LENGTH).describe('Tie-in id of the tap (add_pipe_tap data.tapId).'),
    on: onSchema
      .optional()
      .describe('A new host ({ runPart } | { nozzle } | { equipmentShell }); omit to keep the stored one and re-seat on it.'),
    dn: z.number().int().positive().optional().describe('New nominal size DN of the tap.'),
    purpose: z.enum(TAP_PURPOSES).optional().describe('New purpose: drain, vent or instrument.'),
    endType: z.enum(END_TYPES).optional().describe('New end type of the tap face.'),
    stubMm: z.number().positive().max(MAX_TAP_STUB_MM).optional().describe('New stub length from the surface to the port face, mm.'),
    rating: z.string().optional().describe('New pressure rating of the face.'),
    facing: z.enum(['RF', 'FF', 'RTJ']).optional().describe('New flange facing.'),
    tag: z.string().min(1).max(MAX_TAP_ID_LENGTH).optional().describe('New tag (unique with the tie-in tags).'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuse(doc, 'update_pipe_tap', code, message, ids, paths);
    const piping = getPiping(doc);
    const current = Object.hasOwn(piping.tieIns, params.tapId) ? piping.tieIns[params.tapId] : undefined;
    if (current?.tap === undefined)
      return fail('RTE_TAP_UNKNOWN', `"${params.tapId}" is not a tap (add_pipe_tap makes them)`, [params.tapId], ['tapId']);
    const users = runsAt(doc, current.id);
    if (users.length > 0)
      return fail(
        'RTE_PORT_IN_USE',
        `runs ${users.join(', ')} start or end at ${current.tag}: delete them first`,
        [current.id, ...users],
        ['tapId'],
      );
    const host = params.on === undefined ? current.tap.host : hostOf(doc, params.on);
    if ('code' in host) return fail(host.code, host.message, host.ids, [host.path]);
    const surface = tapSurface(doc, host);
    if (!isSurface(surface)) return fail(surface.code, surface.message, surface.ids, [surface.path]);
    const tag = params.tag ?? current.tag;
    const clash = piping.tieInOrder.find((id) => id !== current.id && piping.tieIns[id]?.tag === tag);
    if (clash !== undefined) return fail('RTE_DUPLICATE_TAG', `tag "${tag}" is used by ${clash}`, [clash], ['tag']);
    const stubMm = params.stubMm ?? current.tap.stubMm;
    const position: Vec3 = add3(surface.point, scale3(surface.direction, stubMm));
    const tap: PipeTap = { purpose: params.purpose ?? current.tap.purpose, host, surface: surface.point, stubMm };
    const rating = params.rating ?? current.port.rating;
    const facing = params.facing ?? current.port.facing;
    const edited: TieInPoint = {
      ...current,
      tag,
      port: {
        position,
        direction: surface.direction,
        dn: params.dn ?? current.port.dn,
        endType: params.endType ?? current.port.endType,
        ...(rating === undefined ? {} : { rating }),
        ...(facing === undefined ? {} : { facing }),
      },
      tap,
    };
    const data = {
      tapId: current.id,
      tag,
      host,
      surfacePoint: surface.point,
      position,
      direction: surface.direction,
      dn: edited.port.dn,
      endType: edited.port.endType,
    };
    if (JSON.stringify(edited) === JSON.stringify(current))
      return {
        document: doc,
        summary: `update_pipe_tap: ${current.tag} (${current.id}) is already seated on ${describeHost(host)}; nothing changed.`,
        affected: [],
        data,
      };
    const next = withPiping(doc, { ...piping, tieIns: { ...piping.tieIns, [current.id]: edited } });
    return {
      ...changed(
        next,
        `update_pipe_tap: tap ${current.id} "${tag}" re-seated on ${describeHost(host)}: port at [${position.map((v) => +v.toFixed(6)).join(', ')}].`,
        [current.id],
      ),
      data,
    };
  },
});

/**
 * @affects removes 1 tap tie-in point from plant.piping
 * @failure unknown tap / a tie-in that is not a tap -> RTE_TAP_UNKNOWN; a run starts or ends at it -> RTE_PORT_IN_USE
 */
export const deletePipeTap = defineCommand({
  name: 'delete_pipe_tap',
  description:
    'Delete a tap made by add_pipe_tap (clears its RTE_TAP_STALE / RTE_TAP_HOST_MISSING finding). A tap that a run starts or ends at is refused (RTE_PORT_IN_USE): delete_pipe_run the runs first. ' +
    'Other tie-ins are refused (RTE_TAP_UNKNOWN). Returns data = { tapId, tag }; affected = [tapId].',
  annotations: { destructive: true },
  params: z.object({ tapId: z.string().min(1).max(MAX_TAP_ID_LENGTH).describe('Tie-in id of the tap (add_pipe_tap data.tapId).') }),
  run: (doc, { tapId }): CommandResult => {
    const piping = getPiping(doc);
    const current = Object.hasOwn(piping.tieIns, tapId) ? piping.tieIns[tapId] : undefined;
    if (current?.tap === undefined)
      return refuse(doc, 'delete_pipe_tap', 'RTE_TAP_UNKNOWN', `"${tapId}" is not a tap (add_pipe_tap makes them)`, [tapId], ['tapId']);
    const users = runsAt(doc, current.id);
    if (users.length > 0)
      return refuse(
        doc,
        'delete_pipe_tap',
        'RTE_PORT_IN_USE',
        `runs ${users.join(', ')} start or end at ${current.tag}: delete them first`,
        [current.id, ...users],
        ['tapId'],
      );
    const { [tapId]: removed, ...tieIns } = piping.tieIns;
    void removed;
    const next = withPiping(doc, { ...piping, tieIns, tieInOrder: piping.tieInOrder.filter((id) => id !== tapId) });
    return { ...changed(next, `delete_pipe_tap: removed tap ${tapId} "${current.tag}".`, [tapId]), data: { tapId, tag: current.tag } };
  },
});
