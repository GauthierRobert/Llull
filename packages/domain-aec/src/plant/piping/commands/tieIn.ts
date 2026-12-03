import { defineCommand, vec3, z } from '@core/commands/schema';
import { relativeVec3 } from '@aec/systems/coordinates/relativeEntry';
import type { CommandResult } from '@core/commands/types';
import { changed } from '@core/commands/noop';
import type { TieInPoint } from '@aec/plant/types';
import { nextId } from '@lib/id';
import { getPiping, refuse, withPiping } from '../model';
import { map3 } from '@lib/vec3';
import { FRAME_PARAM_DESCRIPTION, relativeResolved, frameBasis, frameData, frameSentence, pointIn, vectorIn } from './frameInputs';

export const END_TYPES = ['BW', 'FL', 'SW', 'SC', 'PL', 'WAF', 'LUG'] as const;

/**
 * @affects creates 1 tie-in point in plant.piping (no geometry)
 * @invariant direction stored normalised; tags unique
 * @failure zero direction -> RTE_INVALID_PORT; tag already used -> RTE_DUPLICATE_TAG; a frame read in a non-mm document -> RTE_UNITS_UNSUPPORTED, an alignment / off-axis / scaled frame or a point it cannot place -> RTE_FRAME_UNSUPPORTED
 */
export const addTieInPoint = defineCommand({
  name: 'add_tie_in_point',
  description:
    'Add a piping connection point (tie-in or battery limit) that runs start or end at: position (world, or in the active / given frame), outward face direction (pointing from ' +
    'the connection face toward the pipe), nominal size DN and end type. Lengths in document units (mm in plant documents). Returns the tie-in ' +
    'id (affected[0]) to pass as { portId } to route_pipe / route_problem / auto_route_pipe. Equipment nozzles (add_nozzle) are ports too: "<tag>:<mark>". ' +
    'Refusals: RTE_INVALID_PORT, RTE_DUPLICATE_TAG, RTE_UNITS_UNSUPPORTED (a frame in a non-mm document), RTE_FRAME_UNSUPPORTED. Next: create_pipeline, then route_pipe (compass legs) or auto_route_pipe.',
  params: z.object({
    tag: z.string().min(1).describe('Unique tag, e.g. "TP-1".'),
    position: relativeVec3('Position [x, y, z] of the connection face centre (read in the frame; world by default).'),
    direction: vec3(
      'Outward face direction [dx, dy, dz] (toward the pipe); normalised. Auto-routing needs an axis direction. Read in the frame (rotated to world).',
    ),
    dn: z.number().int().positive().describe('Nominal size DN (e.g. 100).'),
    endType: z
      .enum(END_TYPES)
      .describe(
        'End type: BW butt weld, FL flanged, SW socket weld, SC screwed, PL plain, WAF wafer, LUG lug. A SW or SC port joins a socket-weld (plain-end pipe) or threaded spec; the pipe goes in by the depth of the spec own socket / thread fittings of that size.',
      ),
    rating: z.string().optional().describe("Pressure rating, e.g. 'CL150' or 'PN16'."),
    facing: z.enum(['RF', 'FF', 'RTJ']).optional().describe('Flange facing (flanged ends).'),
    frame: z
      .string()
      .describe(`${FRAME_PARAM_DESCRIPTION} Read in the frame: position (a point) and direction (a vector). The stored tie-in is world.`)
      .optional(),
    kind: z.enum(['tie_in', 'battery_limit']).optional().describe("Point kind (default 'tie_in')."),
  }),
  run: (doc, raw): CommandResult => {
    const relative = relativeResolved(doc, 'add_tie_in_point', raw, () => raw.frame);
    if ('document' in relative) return relative;
    const { tag, position: given, direction: givenDirection, dn, endType, rating, facing, kind = 'tie_in', frame } = relative.params;
    const framing = frameBasis(doc, 'add_tie_in_point', frame);
    if ('document' in framing) return framing;
    const { basis } = framing;
    const placed = pointIn(basis, given);
    if (typeof placed === 'string')
      return refuse(doc, 'add_tie_in_point', 'RTE_FRAME_UNSUPPORTED', placed, [], frame === undefined ? [] : ['frame']);
    const position = placed;
    const direction = vectorIn(basis, givenDirection);
    const piping = getPiping(doc);
    const length = Math.hypot(direction[0], direction[1], direction[2]);
    if (!(length > 1e-12)) return refuse(doc, 'add_tie_in_point', 'RTE_INVALID_PORT', 'the direction is zero', [], ['direction']);
    const clash = piping.tieInOrder.find((id) => piping.tieIns[id]?.tag === tag);
    if (clash !== undefined)
      return refuse(doc, 'add_tie_in_point', 'RTE_DUPLICATE_TAG', `tag "${tag}" is used by ${clash}`, [clash], ['tag']);
    const id = nextId('tie');
    const unit = map3(direction, (v) => v / length);
    const tieIn: TieInPoint = {
      id,
      tag,
      kind,
      port: {
        position,
        direction: unit,
        dn,
        endType,
        ...(rating === undefined ? {} : { rating }),
        ...(facing === undefined ? {} : { facing }),
      },
    };
    const next = withPiping(doc, { ...piping, tieIns: { ...piping.tieIns, [id]: tieIn }, tieInOrder: [...piping.tieInOrder, id] });
    const result = changed(
      next,
      `add_tie_in_point: ${kind} ${id} "${tag}" DN${dn} ${endType} at [${position.join(', ')}] facing [${unit.map((v) => +v.toFixed(6)).join(', ')}].${frameSentence(basis)}`,
      [id],
    );
    return basis === null ? result : { ...result, data: frameData(basis) };
  },
});
