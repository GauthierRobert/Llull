/** set_element_appearance: the library appearance of building elements, re-applied to their generated solids on every regeneration. */

import { APPEARANCE_LIBRARY, libraryAppearance } from '@core/model/appearanceLibrary';
import { isHexColor } from '@lib/isHexColor';
import { defineCommand, z } from '@core/commands/schema';
import { codedRejection } from '@core/commands/noop';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { BimCategory, BuildingElement } from '../types';
import { CATEGORY_LAYER } from '../evaluate/entities';
import { getBuilding, withElement } from '../model';
import { commitBuilding } from '../evaluate/evaluateElements';

const NAME = 'set_element_appearance';

const CATEGORIES = Object.keys(CATEGORY_LAYER) as [BimCategory, ...BimCategory[]];

const REMEDIATION: Readonly<Record<string, string>> = {
  BLD_UNKNOWN_ELEMENT: 'read the element ids with describe_building, or select by categories',
  APPEARANCE_NOT_FOUND: 'read the library ids with list_appearances',
  APPEARANCE_PARAM_INVALID: 'give color as "#rrggbb"',
};

const refuse = (doc: CadDocument, code: string, message: string, ids: readonly string[], path: string): CommandResult =>
  codedRejection(doc, NAME, code, message, REMEDIATION[code] ?? '', ids, [path]);

/** Number of generated entities of `ids` that wear a library appearance in `document`. */
function wearing(document: CadDocument, ids: ReadonlyArray<string>): number {
  let count = 0;
  for (const id of ids)
    for (const entityId of document.building?.elements[id]?.entityIds ?? [])
      if (document.entities[entityId]?.appearance !== undefined) count++;
  return count;
}

/**
 * @affects building.elements[id].appearance and, by regeneration, the appearance (+ colour) of the entities each element generates; affected = element ids then their entities
 * @invariant the appearance lives on the element as { libraryId, color? } (source of truth): it survives regeneration (assembly parts keep it by id), save / load and replay; visual only
 * @invariant appearance null removes the override (the element returns to its default colour)
 * @failure unknown element -> BLD_UNKNOWN_ELEMENT; nothing selected -> BLD_UNKNOWN_ELEMENT; unknown library id -> APPEARANCE_NOT_FOUND; bad colour -> APPEARANCE_PARAM_INVALID. All no-op.
 */
export const setElementAppearance = defineCommand({
  name: NAME,
  description:
    'Give building elements (walls, slabs, steel members, pipes, trays, pipe supports, equipment, ...) an appearance from the offline library ' +
    `(ids: ${APPEARANCE_LIBRARY.map((entry) => entry.id).join(', ')}; list_appearances describes them) for render_realistic. ` +
    'Use this instead of apply_appearance / assign_material, which are refused on building geometry (it is derived from the element). ' +
    'The appearance is stored on the element and re-applied to its generated solids whenever it is regenerated (also when a platform / pipe rack assembly is regenerated) or the file is reloaded. ' +
    '`color` replaces the base colour (e.g. the paint colour). appearance null removes the override. Visual only. ' +
    'Refusals carry error.code BLD_UNKNOWN_ELEMENT, APPEARANCE_NOT_FOUND, APPEARANCE_PARAM_INVALID.',
  annotations: { idempotent: true },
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
    if (ids.length === 0)
      return refuse(
        doc,
        'BLD_UNKNOWN_ELEMENT',
        'no element selected: give elementIds and / or categories that have elements',
        [],
        'elementIds',
      );
    if (unknown.length > 0)
      return refuse(doc, 'BLD_UNKNOWN_ELEMENT', `unknown building element(s): ${unknown.join(', ')}`, unknown, 'elementIds');
    if (appearance !== null && libraryAppearance(appearance) === undefined)
      return refuse(
        doc,
        'APPEARANCE_NOT_FOUND',
        `no library appearance '${appearance}' (known: ${APPEARANCE_LIBRARY.map((e) => e.id).join(', ')})`,
        [],
        'appearance',
      );
    if (appearance !== null && color !== undefined && !isHexColor(color))
      return refuse(doc, 'APPEARANCE_PARAM_INVALID', `color must be a "#rrggbb" hex colour, got '${color}'`, [], 'color');
    let next = building;
    for (const id of ids) {
      const { appearance: _previous, ...rest } = building.elements[id] as BuildingElement;
      const stored =
        appearance === null ? rest : { ...rest, appearance: { libraryId: appearance, ...(color !== undefined ? { color } : {}) } };
      next = withElement(next, stored as BuildingElement);
    }
    return commitBuilding(doc, next, ids, (document) =>
      appearance === null
        ? `Removed the appearance of ${ids.length} element(s): ${ids.join(', ')}.`
        : `Set appearance '${appearance}'${color !== undefined ? ` ${color}` : ''} on ${ids.length} element(s) (${ids.join(', ')}); ` +
          `${wearing(document, ids)} generated solid(s) now wear it.`,
    );
  },
});
