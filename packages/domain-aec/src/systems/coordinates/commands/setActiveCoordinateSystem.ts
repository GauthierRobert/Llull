/** `set_active_coordinate_system` (S3P-CRD-02): the frame placement commands read their coordinates in. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCoordinates } from '../codes';
import { resolveFrame } from '../frames';
import { ACTIVE_FRAME_COMMANDS, WORLD_FRAME } from '../inputFrame';
import { getCoordinates, withCoordinates } from '../model';

/**
 * @affects systems.coordinates.active (set or removed; document state, so replay is deterministic)
 * @invariant only the commands named in this description read their coordinate inputs in the active frame; every other command takes world coordinates, always; the command's own `frame` param wins over the active frame, and `frame: "world"` bypasses it
 * @failure unknown frame (or "map" without a map conversion / site CRS) -> CRD_FRAME_UNKNOWN
 */
export const setActiveCoordinateSystem = defineCommand({
  name: 'set_active_coordinate_system',
  description:
    'Set (or clear) the active coordinate frame: a system (define_coordinate_system), ship frames (define_ship_frames), an alignment (define_alignment_frame) or "map". Omit `frame` or pass "world" to clear. ' +
    `Commands that read their coordinate inputs in the active frame: ${ACTIVE_FRAME_COMMANDS.join(', ')}. ` +
    'Each also takes its own `frame` param (a frame id / name, or "world" to bypass the active frame); no other command is affected: all others take world coordinates. ' +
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
      summary: `Active coordinate system: ${frame.name} (${frame.kind}); ${ACTIVE_FRAME_COMMANDS.join(', ')} read their coordinates in it.`,
      affected: [frame.id],
      data: { active: { id: frame.id, name: frame.name, kind: frame.kind }, honouredBy: ACTIVE_FRAME_COMMANDS },
    };
  },
});
