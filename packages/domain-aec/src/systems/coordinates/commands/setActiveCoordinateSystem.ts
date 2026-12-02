/** `set_active_coordinate_system` (S3P-CRD-02): the frame placement commands read their coordinates in. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCoordinates } from '../codes';
import { resolveFrame } from '../frames';
import { ACTIVE_FRAME_COMMANDS } from '../inputFrame';
import { WORLD_FRAME, getCoordinates, withCoordinates } from '../model';

/**
 * @affects systems.coordinates.active (set or removed; document state, so replay is deterministic)
 * @invariant only the commands named in this description read their coordinate inputs in the active frame; every other command takes world coordinates, always; the command's own `frame` param wins over the active frame, and `frame: "world"` bypasses it
 * @failure unknown frame (or "map" without a map conversion / site CRS) -> CRD_FRAME_UNKNOWN
 */
export const setActiveCoordinateSystem = defineCommand({
  name: 'set_active_coordinate_system',
  description:
    'Set (or clear) the active coordinate frame: a system (define_coordinate_system), ship frames (define_ship_frames), an alignment (define_alignment_frame) or "map". Omit `frame` or pass "world" to clear. ' +
    `Commands that read their coordinate inputs in the active frame: ${ACTIVE_FRAME_COMMANDS.join(', ')}. By frame kind: ` +
    'coordinates_in_frame and the plant equipment placements (add_vessel, add_process_column, add_heat_exchanger, add_storage_tank, add_pump: location and plan rotation) convert in every kind; ' +
    'define_space converts in coordinate systems, ship frames and the map, and is REFUSED with an alignment frame (SPC_FRAME_UNSUPPORTED: a box has no station / offset form; pass frame "world" or an affine frame); ' +
    'route_pipe, route_duct and route_containment (and, for pipes, add_branch, edit_route, add_tie_in_point, route_problem, auto_route_pipe, route_lines_order and auto_route_lines: points, keep-out boxes, displacements, directions) convert from / to / via points and compass or vector directions (legs, open-end directions) for axis-aligned frames only (rotation a multiple of 90 degrees, ship signs allowed, map scale 1; lengths stay mm) and are REFUSED (RTE_ / HVC_ / ELC_FRAME_UNSUPPORTED) with an alignment or off-axis frame: pass frame "world" or clear it; ' +
    'add_elevation_plane and add_radial_grid use an active coordinate system only and are REFUSED (CRD_ACTIVE_UNSUPPORTED) with a ship, alignment or map frame unless `system` is given. ' +
    'Each also takes its own `frame` (or `system`) param (a frame id / name, or "world" to bypass the active frame); no other command is affected: all others take world coordinates, always. ' +
    'A command that used the active frame says so in its summary. The state is stored in the document. Returns data { active: { id, name, kind } | null, honouredBy: [...] }.',
  annotations: { idempotent: true },
  params: z.object({
    frame: z.string().describe('Id or name of the frame to activate; omit or "world" to clear (world coordinates).').optional(),
  }),
  run: (doc, { frame: reference }): CommandResult => {
    const coordinates = getCoordinates(doc);
    if (reference === undefined || reference === WORLD_FRAME) {
      const { active: _cleared, ...rest } = coordinates;
      return {
        document: coordinates.active === undefined ? doc : withCoordinates(doc, rest),
        summary: 'No active coordinate system: placement commands read world coordinates.',
        affected: [],
        data: { active: null, honouredBy: ACTIVE_FRAME_COMMANDS },
      };
    }
    const frame = resolveFrame(doc, reference);
    if (frame === undefined)
      return refuseCoordinates(
        doc,
        'set_active_coordinate_system',
        'CRD_FRAME_UNKNOWN',
        `no coordinate frame "${reference}"`,
        [reference],
        ['frame'],
      );
    return {
      document: withCoordinates(doc, { ...coordinates, active: frame.id }),
      summary: `Active coordinate system: ${frame.name} (${frame.kind}); ${ACTIVE_FRAME_COMMANDS.join(', ')} read their coordinates in it (add_elevation_plane / add_radial_grid only in a coordinate system, define_space not in an alignment: they refuse).`,
      affected: [frame.id],
      data: { active: { id: frame.id, name: frame.name, kind: frame.kind }, honouredBy: ACTIVE_FRAME_COMMANDS },
    };
  },
});
