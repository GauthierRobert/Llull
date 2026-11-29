/** set_element_appearance: the library appearance of building elements, re-applied to their generated solids on every regeneration. */

import type { Appearance } from '@core/model/appearance';
import { APPEARANCE_LIBRARY, libraryAppearance } from '@core/model/appearanceLibrary';
import { isHexColor } from '@lib/isHexColor';
import { defineCommand, z } from '@core/commands/schema';
import { noop } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { BimCategory, BuildingElement } from '../types';
import { getBuilding, withElement } from '../model';
import { commitBuilding } from '../evaluate/evaluateElements';

const NAME = 'set_element_appearance';

const CATEGORIES = [
  'grid',
  'wall',
  'door',
  'window',
  'slab',
  'column',
  'beam',
  'stair',
  'room',
  'member',
  'footing',
  'panel',
  'equipment',
  'pipe',
  'tray',
  'plate',
  'curvedWall',
  'connection',
  'pipeSupport',
  'grating',
  'railing',
  'ladder',
  'steelStair',
  'radialStair',
  'assembly',
] as const satisfies ReadonlyArray<BimCategory>;

/**
 * @affects building.elements[id].appearance and, by regeneration, the appearance (+ colour) of the entities each element generates; affected = element ids then their entities
 * @invariant the appearance lives on the element (source of truth): it survives regeneration, save / load and replay; visual only (quantities, mass, analysis untouched)
 * @invariant appearance null removes the override (the element returns to its default colour)
 * @failure unknown library id, bad colour, neither elementIds nor categories (or nothing selected), unknown elementIds -> no-op naming the problem
 */
export const setElementAppearance = defineCommand({
  name: NAME,
  description:
    'Give building elements (walls, slabs, steel members, pipes, trays, pipe supports, equipment, ...) an appearance from the offline library ' +
    `(ids: ${APPEARANCE_LIBRARY.map((entry) => entry.id).join(', ')}; list_appearances describes them) for render_realistic. ` +
    'Use this instead of apply_appearance / assign_material, which are refused on building geometry (it is derived from the element). ' +
    'The appearance is stored on the element and re-applied to its generated solids whenever it is regenerated or the file is reloaded; ' +
    'regenerating a platform / pipe rack assembly (update_access_platform / update_pipe_rack) re-creates its parts without it, so apply it afterwards. ' +
    '`color` replaces the base colour (e.g. the paint colour). appearance null removes the override. Visual only.',
  params: z.object({
    elementIds: z
      .array(z.string())
      .optional()
      .describe('Building element ids, e.g. ["member-1", "pipe-3"] (describe_building lists them). Give elementIds, categories or both.'),
    categories: z
      .array(z.enum(CATEGORIES))
      .optional()
      .describe(
        'Every element of these categories gets the appearance, e.g. ["member", "pipe", "tray", "pipeSupport"]. Added to elementIds.',
      ),
    appearance: z
      .string()
      .nullable()
      .describe('Library id, e.g. "steel", "painted", "galvanised", "concrete", "glass"; null removes the element appearance.'),
    color: z
      .string()
      .optional()
      .describe('Hex "#rrggbb" that replaces the base colour of the library appearance. Ignored when appearance is null.'),
  }),
  run: (doc, { elementIds = [], categories = [], appearance, color }): CommandResult => {
    const building = getBuilding(doc);
    const byCategory = building.elementOrder.filter((id) => categories.includes(building.elements[id]?.category as BimCategory));
    const ids = [...new Set([...elementIds, ...byCategory])];
    const unknown = ids.filter((id) => building.elements[id] === undefined);
    if (ids.length === 0 || unknown.length > 0)
      return noop(
        doc,
        `${NAME} failed: give elementIds of existing building elements and / or categories that have elements${unknown.length > 0 ? ` (unknown: ${unknown.join(', ')})` : ''}.`,
      );
    if (color !== undefined && !isHexColor(color))
      return noop(doc, `${NAME} failed: color must be a "#rrggbb" hex colour, got '${color}'.`);
    let resolved: Appearance | undefined;
    if (appearance !== null) {
      const entry = libraryAppearance(appearance);
      if (entry === undefined)
        return noop(
          doc,
          `${NAME} failed: no library appearance '${appearance}' (known: ${APPEARANCE_LIBRARY.map((e) => e.id).join(', ')}).`,
        );
      resolved = {
        ...entry.appearance,
        ...(color !== undefined ? { baseColor: { ...entry.appearance.baseColor, value: color } } : {}),
        libraryId: entry.id,
      };
    }
    let next = building;
    for (const id of ids) {
      const { appearance: _previous, ...rest } = building.elements[id] as BuildingElement;
      next = withElement(next, (resolved === undefined ? rest : { ...rest, appearance: resolved }) as BuildingElement);
    }
    return commitBuilding(doc, next, ids, (document) =>
      resolved === undefined
        ? `Removed the appearance of ${ids.length} element(s): ${ids.join(', ')}.`
        : `Set appearance '${resolved.libraryId}'${color !== undefined ? ` ${color}` : ''} on ${ids.length} element(s) (${ids.join(', ')}); ` +
          `${ids.reduce((count, id) => count + (document.building?.elements[id]?.entityIds.length ?? 0), 0)} generated solid(s) updated.`,
    );
  },
});
