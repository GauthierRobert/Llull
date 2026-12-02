/** `set_ex_rating` (FR-S3P-24): the explosion-protection rating of equipment, read by `check_hazardous_areas`. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import { refuseSpaces } from '../codes';
import { GAS_GROUPS, T_CLASSES, getSpaces, withSpaces, type ExRating } from '../model';

/**
 * @affects systems.spaces.ratings[element id]
 * @invariant atomic: one unknown object refuses all; ratings are recorded as given (IEC 60079-0 category 1 = Ga, 2 = Gb, 3 = Gc) and never defaulted
 * @failure unknown object -> SPC_OBJECT_UNKNOWN; empty objectIds -> SPC_RATING_INVALID
 */
export const setExRating = defineCommand({
  name: 'set_ex_rating',
  description:
    'Record the Ex rating of equipment or building elements (objectIds = equipment tags / marks or element ids): category 1 (Ga), 2 (Gb) or 3 (Gc), gasGroup IIA / IIB / IIC and tClass T1..T6 of the certificate. ' +
    'check_hazardous_areas compares it with the hazardous spaces the object overlaps. Overwrites an earlier rating. Returns data.ratings { <element id>: { category, gasGroup, tClass } }.',
  params: z.object({
    objectIds: z.array(z.string().min(1)).max(10000).describe('Equipment tags (marks) or building element ids.'),
    category: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .describe('Equipment category: 1 (very high protection, Ga), 2 (high, Gb), 3 (normal, Gc).'),
    gasGroup: z.enum(GAS_GROUPS).describe('Gas group the equipment is certified for (IIC covers IIB covers IIA).'),
    tClass: z.enum(T_CLASSES).describe('Temperature class of the equipment (T1 450 C .. T6 85 C max surface temperature).'),
  }),
  run: (doc, { objectIds, category, gasGroup, tClass }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'set_ex_rating', code, message, ids);
    if (objectIds.length === 0) return fail('SPC_RATING_INVALID', 'objectIds is empty');
    const building = getBuilding(doc);
    const resolved: string[] = [];
    for (const reference of objectIds) {
      const element =
        findEquipment(building, reference) ?? (Object.hasOwn(building.elements, reference) ? building.elements[reference] : undefined);
      if (element === undefined) return fail('SPC_OBJECT_UNKNOWN', `no equipment or element "${reference}"`, [reference]);
      resolved.push(element.id);
    }
    const rating: ExRating = { category, gasGroup, tClass };
    const slice = getSpaces(doc);
    const ratings = { ...slice.ratings, ...Object.fromEntries(resolved.map((id) => [id, rating])) };
    return {
      document: withSpaces(doc, { ...slice, ratings }),
      summary: `Rated ${resolved.length} object(s) category ${category} ${gasGroup} ${tClass}: ${resolved.join(', ')}.`,
      affected: resolved,
      data: { ratings: Object.fromEntries(resolved.map((id) => [id, rating])) },
    };
  },
});
