/** `set_ex_rating` (FR-S3P-24): the explosion-protection rating of equipment, read by `check_hazardous_areas`. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import { refuseSpaces } from '../codes';
import { DUST_GROUPS, GAS_GROUPS, MAX_SURFACE_TEMP_C, PROTECTION_TYPES, T_CLASSES, getSpaces, withSpaces, type ExRating } from '../model';

/**
 * @affects systems.spaces.ratings[element id]
 * @invariant atomic: one unknown object refuses all; ratings are recorded as given (IEC 60079-0 category 1 = Ga / Da, 2 = Gb / Db, 3 = Gc / Dc) and never defaulted; a gas pair and / or a dust pair, never half a pair
 * @failure unknown object -> SPC_OBJECT_UNKNOWN; empty objectIds -> SPC_RATING_INVALID
 */
export const setExRating = defineCommand({
  name: 'set_ex_rating',
  description:
    'Record the Ex rating of equipment or building elements (objectIds = equipment tags / marks or element ids): category 1 (EPL Ga / Da), 2 (Gb / Db) or 3 (Gc / Dc) of the certificate (dustCategory when the dust category differs, e.g. II 2G 3D), ' +
    'for gas gasGroup IIA / IIB / IIC with tClass T1..T6, for dust dustGroup IIIA / IIIB / IIIC with maxSurfaceTempC (give the pair of the atmospheres the equipment is certified for, at least one), ' +
    'and optionally protection = the types of protection it uses: d (flameproof), e (increased safety), ia / ib / ic (intrinsic safety), ma / mb / mc (encapsulation), o (oil), px / py / pz (pressurisation), q (powder), ec (non-sparking), ta / tb / tc (dust by enclosure). ' +
    'check_hazardous_areas compares it with the gas (0 / 1 / 2) and dust (20 / 21 / 22) hazardous spaces the object overlaps. Overwrites an earlier rating. Returns data.ratings { <element id>: { category, gasGroup?, tClass?, dustGroup?, maxSurfaceTempC?, protection? } }.',
  params: z.object({
    objectIds: z.array(z.string().min(1)).max(10000).describe('Equipment tags (marks) or building element ids.'),
    category: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .describe('Equipment category: 1 (very high protection, Ga), 2 (high, Gb), 3 (normal, Gc).'),
    dustCategory: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .describe('Dust category when it differs from category (a certificate II 2G 3D: category 2, dustCategory 3); needs the dust pair.')
      .optional(),
    gasGroup: z.enum(GAS_GROUPS).describe('Gas group the equipment is certified for (IIC covers IIB covers IIA); with tClass.').optional(),
    tClass: z
      .enum(T_CLASSES)
      .describe('Temperature class of the equipment (T1 450 C .. T6 85 C max surface temperature); with gasGroup.')
      .optional(),
    dustGroup: z
      .enum(DUST_GROUPS)
      .describe('Dust group the equipment is certified for (IIIC covers IIIB covers IIIA); with maxSurfaceTempC.')
      .optional(),
    maxSurfaceTempC: z
      .number()
      .describe(`Maximum surface temperature of the equipment in dust, degrees C (> 0, at most ${MAX_SURFACE_TEMP_C}); with dustGroup.`)
      .optional(),
    protection: z
      .array(z.enum(PROTECTION_TYPES))
      .max(PROTECTION_TYPES.length)
      .describe('Types of protection of the equipment (IEC 60079 series).')
      .optional(),
  }),
  run: (doc, { objectIds, category, dustCategory, gasGroup, tClass, dustGroup, maxSurfaceTempC, protection }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'set_ex_rating', code, message, ids);
    if (objectIds.length === 0) return fail('SPC_RATING_INVALID', 'objectIds is empty');
    if ((gasGroup === undefined) !== (tClass === undefined)) return fail('SPC_RATING_INVALID', 'gasGroup and tClass go together');
    if ((dustGroup === undefined) !== (maxSurfaceTempC === undefined))
      return fail('SPC_RATING_INVALID', 'dustGroup and maxSurfaceTempC go together');
    if (gasGroup === undefined && dustGroup === undefined)
      return fail('SPC_RATING_INVALID', 'rate the equipment for gas (gasGroup, tClass) and / or dust (dustGroup, maxSurfaceTempC)');
    if (dustCategory !== undefined && dustGroup === undefined)
      return fail('SPC_RATING_INVALID', 'dustCategory needs the dust pair (dustGroup, maxSurfaceTempC)');
    if (maxSurfaceTempC !== undefined && !(maxSurfaceTempC > 0 && maxSurfaceTempC <= MAX_SURFACE_TEMP_C))
      return fail('SPC_RATING_INVALID', `maxSurfaceTempC must be in (0, ${MAX_SURFACE_TEMP_C}] degrees C`);
    const building = getBuilding(doc);
    const resolved: string[] = [];
    for (const reference of objectIds) {
      const element =
        findEquipment(building, reference) ?? (Object.hasOwn(building.elements, reference) ? building.elements[reference] : undefined);
      if (element === undefined) return fail('SPC_OBJECT_UNKNOWN', `no equipment or element "${reference}"`, [reference]);
      resolved.push(element.id);
    }
    const rating: ExRating = {
      category,
      ...(dustCategory === undefined ? {} : { dustCategory }),
      ...(gasGroup === undefined || tClass === undefined ? {} : { gasGroup, tClass }),
      ...(dustGroup === undefined || maxSurfaceTempC === undefined ? {} : { dustGroup, maxSurfaceTempC }),
      ...(protection === undefined || protection.length === 0 ? {} : { protection: [...new Set(protection)] }),
    };
    const slice = getSpaces(doc);
    const ratings = { ...slice.ratings, ...Object.fromEntries(resolved.map((id) => [id, rating])) };
    return {
      document: withSpaces(doc, { ...slice, ratings }),
      summary: `Rated ${resolved.length} object(s) category ${category}${gasGroup === undefined ? '' : ` ${gasGroup} ${tClass}`}${dustGroup === undefined ? '' : ` dust ${dustGroup} max ${maxSurfaceTempC} C`}${rating.protection === undefined ? '' : ` Ex ${rating.protection.join(' ')}`}: ${resolved.join(', ')}.`,
      affected: resolved,
      data: { ratings: Object.fromEntries(resolved.map((id) => [id, rating])) },
    };
  },
});
