import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from '../codes';
import type { Fail } from '../stair/steelStairPhases';
import { commitRadial } from './radialCommit';
import { resolveSpiral, resolveWinder, type Resolved } from './radialResolve';

const WINDER_ONLY = ['going', 'straightTreads', 'winders', 'width', 'walklineOffset', 'stringerProfile'] as const;
const SPIRAL_ONLY = ['outerRadius', 'treadAngle', 'columnProfile'] as const;

/**
 * @affects replaces the geometry of 1 radialStair element (id, mark and level kept): its treads and section runs are regenerated as entities on layer S-STAR
 * @invariant re-resolves through the same generator as add_winder_stair / add_spiral_stair from the stored inputs with the given fields replaced; riserMax defaults to the stored riser height; no rule is checked (none cited)
 * @failure unknown id or not a radialStair -> STA_UNKNOWN_ELEMENT; a winder-only field on a spiral (or the reverse), a winder stored without its inputs, or any add_* geometry refusal -> STA_INVALID_GEOMETRY / STA_GRATING_TYPE_UNKNOWN; no field given -> no-op
 */
export const updateRadialStair = defineCommand({
  name: 'update_radial_stair',
  description:
    'Edit a winder or spiral stair (add_winder_stair / add_spiral_stair) by id: give only the fields to change, the rest are kept. The stair is re-resolved by the same generator, so its treads, sections, mass and plan symbol follow; id, mark and level stay. Lengths in DOCUMENT UNITS, angles in RADIANS. ' +
    'Both forms: start, angle, rise, riserMax (default = the stored riser height, so a changed `rise` keeps close to the same riser), turn, tread. ' +
    'Winder only: going, straightTreads, winders, width, walklineOffset, stringerProfile. Spiral only: outerRadius, treadAngle, columnProfile. A field of the other form is refused. A winder saved before this command existed has no stored inputs: delete it and add it again. ' +
    'No winder / spiral rule is cited, so none is checked. Result data: as add_winder_stair / add_spiral_stair plus stairId, changed[] (the fields given).',
  params: z.object({
    id: z.string().describe('Id of the radialStair element (from add_winder_stair / add_spiral_stair or describe_building).'),
    start: vec3('New foot position [x, y, z], DOCUMENT UNITS (z relative to the level).').optional(),
    angle: z.number().optional().describe('New plan angle in RADIANS from +X.'),
    rise: z.number().positive().optional().describe('New total rise, DOCUMENT UNITS.'),
    riserMax: z.number().positive().optional().describe('Largest riser height, DOCUMENT UNITS. Default: the stored riser height.'),
    turn: z.enum(['left', 'right']).optional().describe('New turn direction seen from above going up.'),
    tread: z
      .object({
        kind: z.enum(['grating', 'checker_plate']).describe('"grating" needs gratingType, "checker_plate" needs thickness.'),
        gratingType: z.string().optional().describe('Catalogue key from list_grating_types (kind "grating").'),
        thickness: z.number().positive().optional().describe('Plate thickness, DOCUMENT UNITS (kind "checker_plate").'),
      })
      .optional()
      .describe('New tread surface: { kind: "grating", gratingType } or { kind: "checker_plate", thickness }.'),
    going: z.number().positive().optional().describe('Winder only: depth of each straight tread, DOCUMENT UNITS.'),
    straightTreads: z.number().int().min(1).optional().describe('Winder only: straight treads of the first flight.'),
    winders: z.number().int().min(2).optional().describe('Winder only: wedge treads of the turn (2+).'),
    width: z.number().positive().optional().describe('Winder only: stair width, DOCUMENT UNITS.'),
    walklineOffset: z
      .number()
      .positive()
      .optional()
      .describe('Winder only: inner corner to walkline, DOCUMENT UNITS (<= width); reported, never judged.'),
    stringerProfile: z.string().optional().describe('Winder only: steel catalogue name of the stringers.'),
    outerRadius: z.number().positive().optional().describe('Spiral only: radius of the outer tread edge, DOCUMENT UNITS.'),
    treadAngle: z.number().positive().max(Math.PI).optional().describe('Spiral only: angle of each tread, RADIANS (> 0, at most pi).'),
    columnProfile: z.string().optional().describe('Spiral only: catalogue name of the CHS centre column.'),
  }),
  run: (doc, params): CommandResult => {
    const fail: Fail = (code, message, paths = [], ids = []) => refuse(doc, 'update_radial_stair', code, message, ids, paths);
    const stair = doc.building?.elements[params.id];
    if (stair?.category !== 'radialStair')
      return fail('STA_UNKNOWN_ELEMENT', `${params.id} is not a winder or spiral stair (radialStair)`, ['id'], [params.id]);
    const given = Object.entries(params).filter(([key, value]) => key !== 'id' && value !== undefined);
    const wrong = (stair.form === 'winder' ? SPIRAL_ONLY : WINDER_ONLY).filter((key) => params[key] !== undefined);
    if (wrong.length > 0)
      return fail(
        'STA_INVALID_GEOMETRY',
        `${wrong.join(', ')} apply to ${stair.form === 'winder' ? 'spiral' : 'winder'} stairs, ${params.id} is a ${stair.form}`,
        wrong,
        [params.id],
      );
    if (given.length === 0) return noop(doc, `update_radial_stair: no field given for ${params.id}; nothing changed.`);
    const common = {
      start: params.start ?? stair.start,
      angle: params.angle ?? stair.angle,
      rise: params.rise ?? stair.rise,
      riserMax: params.riserMax ?? stair.riserHeight,
      turn: params.turn ?? stair.turn,
      tread: params.tread ?? stair.tread,
    };
    let resolved: Resolved;
    if (stair.form === 'spiral') {
      const sector = stair.sector;
      if (sector === undefined)
        return fail(
          'STA_INVALID_GEOMETRY',
          `${params.id} is stored without its sector: delete it and add_spiral_stair again`,
          [],
          [params.id],
        );
      resolved = resolveSpiral(
        doc,
        {
          ...common,
          outerRadius: params.outerRadius ?? sector.outerRadius,
          treadAngle: params.treadAngle ?? sector.treadAngle,
          columnProfile: params.columnProfile ?? stair.profile,
        },
        fail,
      );
    } else {
      const inputs = stair.winder;
      if (inputs === undefined)
        return fail(
          'STA_INVALID_GEOMETRY',
          `${params.id} is stored without its winder inputs: delete it and add_winder_stair again`,
          [],
          [params.id],
        );
      const walklineOffset = params.walklineOffset ?? inputs.walklineOffset;
      resolved = resolveWinder(
        doc,
        {
          ...common,
          going: params.going ?? inputs.going,
          straightTreads: params.straightTreads ?? inputs.straightTreads,
          winders: params.winders ?? inputs.winders,
          width: params.width ?? stair.width,
          walklineOffset,
          stringerProfile: params.stringerProfile ?? stair.profile,
        },
        fail,
      );
    }
    if (!resolved.ok) return resolved.result;
    const result = commitRadial(doc, { ...resolved.value, name: 'update_radial_stair', levelId: stair.levelId }, stair);
    return result.data === undefined ? result : { ...result, data: { ...result.data, changed: given.map(([key]) => key) } };
  },
});
