/** `reserve_cableway` (S3P-ELE-02): a space-reserving cableway run, free width / height, that cables route through before trays are designed. */

import { defineCommand, looseVec3, z } from '@core/commands/schema';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { COMPASS_NAMES } from '../../shared/linearRoute';
import { SEGREGATION_CLASSES } from '../model';

/**
 * @affects systems.electrical.runs[new id] (type reservation) + derived read-only body per segment and bend; route_cables / check_electrical / check_clashes / takeoff / IFC see it like any run
 * @invariant a reservation has its own widthMm x heightMm (not a spec width); a bend radius still comes from the spec; the fill of its cables is judged against width x height x the spec fillLimit
 * @failure unknown spec -> ELC_SPEC_UNKNOWN; width / height <= 0, bad classes / barriers, bad legs -> ELC_ROUTE_INVALID; a turn without a spec bend -> ELC_NO_FITTING; non-mm document -> ELC_UNITS_UNSUPPORTED
 */
export const reserveCableway = defineCommand({
  name: 'reserve_cableway',
  description:
    'Reserve space for a cableway before it is designed: a run of free section widthMm x heightMm (any size, not a spec width) from a start point along compass legs, with a segregation class ' +
    '(or barriers + classes for partitions). Cables can be routed through it (route_cables) and are checked like in a tray (fill against width x height x the spec fillLimit, separation, bends); check_electrical lists ' +
    'ELC_RESERVATION_UNDESIGNED while cables run in a reservation. The spec only supplies the bend radius / fittings (bend). Same result as route_containment type reservation. Document must be in mm.',
  params: z.object({
    specId: z.string().describe('Containment spec id (import_containment_spec): bend radii and the fill limit.'),
    widthMm: z.number().describe('Reserved width, mm (> 0).'),
    heightMm: z.number().describe('Reserved height, mm (> 0).'),
    segregation: z.enum(SEGREGATION_CLASSES).describe('Segregation class of the whole reservation.').optional(),
    barriers: z
      .array(z.number())
      .describe('Segregation barrier positions across the width, mm, strictly increasing and inside (0, width).')
      .optional(),
    classes: z.array(z.enum(SEGREGATION_CLASSES)).describe('One class per partition (barriers.length + 1).').optional(),
    from: looseVec3('Start point [x, y, z], mm.'),
    legs: z
      .array(
        z.object({
          direction: z
            .union([z.enum(COMPASS_NAMES), looseVec3('Direction vector [dx, dy, dz].')])
            .describe('Compass name or direction vector.'),
          length: z.number().describe('Leg length, mm, corner to corner (> 0).'),
        }),
      )
      .describe('Legs from the start, in order; a turn gets a spec bend.'),
  }),
  run: (doc, raw, ctx): CommandResult =>
    execute(
      doc,
      'route_containment',
      {
        specId: raw.specId,
        type: 'reservation',
        widthMm: raw.widthMm,
        heightMm: raw.heightMm,
        ...(raw.segregation === undefined ? {} : { segregation: raw.segregation }),
        ...(raw.barriers === undefined ? {} : { barriers: raw.barriers }),
        ...(raw.classes === undefined ? {} : { classes: raw.classes }),
        from: { point: raw.from },
        legs: raw.legs,
      },
      ctx,
    ),
});
