/** set_appearance_rule — give every entity a tag / name selects a library appearance, as document data (closes RV1 V6 `appearance-coverage`). */

import type { AppearanceModel, AppearanceRule } from '../../model/appearance';
import { APPEARANCE_RULE_ID, ruleMatches } from '../../model/appearance';
import { APPEARANCE_LIBRARY, libraryAppearance, libraryCopy } from '../../model/appearanceLibrary';
import type { CadDocument } from '../../model/types';
import { isHexColor } from '../../lib/isHexColor';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed } from '../noop';
import { describeAppearance } from './appearanceChannels';
import { refuseAppearance } from './refusal';

const COMMAND = 'set_appearance_rule';

/** The document's appearance slice, created empty when absent. */
export const appearanceSlice = (doc: CadDocument): AppearanceModel => doc.appearance ?? { textures: {}, textureOrder: [] };

/** Top-level entities (document order) a rule selects, and how many of them keep their own override. */
export function ruleReach(doc: CadDocument, rule: Pick<AppearanceRule, 'tag' | 'nameContains'>): { matched: number; overridden: number } {
  let matched = 0;
  let overridden = 0;
  for (const id of doc.order) {
    const entity = doc.entities[id];
    if (entity === undefined || !ruleMatches(rule, entity)) continue;
    matched += 1;
    if (entity.appearance !== undefined) overridden += 1;
  }
  return { matched, overridden };
}

/**
 * @affects appearance.rules (the rule with `id` replaced in place, else appended); no entity is edited, so derived geometry stays untouched
 * @invariant precedence at draw time: entity override > first matching rule > material appearance; rules survive re-derivation and save / load
 * @failure unknown library id, bad colour, bad id, neither tag nor nameContains -> no-op with APPEARANCE_* code
 */
export const setAppearanceRule = defineCommand({
  name: COMMAND,
  description:
    'Give every entity that a tag and / or a name selects an appearance from the offline library (ids: ' +
    APPEARANCE_LIBRARY.map((entry) => entry.id).join(', ') +
    '), as a document rule. Use it for plugin-generated geometry (building members, equipment, gratings, railings, pipes), which refuses ' +
    'apply_appearance: a rule edits no entity, so it follows regeneration and save / load. An entity override (apply_appearance entityIds) beats ' +
    "a rule; a rule beats the material appearance and an instance's look on its component children; the first matching rule in order wins. " +
    'A rule selects solids, meshes and sheets (component children by their own tags and names), never an instance entity. The reach in the ' +
    'summary counts top-level entities. Setting an existing id replaces that rule in place. ' +
    'Visual only: materials, mass and analysis are untouched. remove_appearance_rule deletes one; list_appearances lists them with their reach. ' +
    'Refusals carry error.code APPEARANCE_NOT_FOUND, APPEARANCE_PARAM_INVALID, APPEARANCE_RULE_INVALID.',
  params: z.object({
    id: z.string().describe('Rule id: 1-64 letters, digits, "_", "-" or ".", e.g. "steel-members". An existing id is replaced in place.'),
    appearance: z.string().describe('Library id, e.g. "painted", "galvanised", "steel", "stainless", "concrete", "insulation_cladding".'),
    tag: z
      .string()
      .optional()
      .describe('Exact entity tag to match, e.g. "member", "equipment", "grating", "railing", "pipe" (find_entities shows tags).'),
    nameContains: z.string().optional().describe('Case-insensitive substring of the entity name to match, e.g. "CV-1". ANDed with tag.'),
    color: z.string().optional().describe('Hex "#rrggbb" that replaces the base colour of the library appearance (e.g. the paint colour).'),
  }),
  run: (doc, params): CommandResult => {
    const entry = libraryAppearance(params.appearance);
    if (entry === undefined)
      return refuseAppearance(
        doc,
        COMMAND,
        'APPEARANCE_NOT_FOUND',
        `no library appearance '${params.appearance}' (known: ${APPEARANCE_LIBRARY.map((e) => e.id).join(', ')})`,
        { path: 'appearance' },
      );
    if (params.color !== undefined && !isHexColor(params.color))
      return refuseAppearance(doc, COMMAND, 'APPEARANCE_PARAM_INVALID', `color must be a "#rrggbb" hex colour, got '${params.color}'`, {
        path: 'color',
      });
    if (!APPEARANCE_RULE_ID.test(params.id))
      return refuseAppearance(doc, COMMAND, 'APPEARANCE_RULE_INVALID', `rule id '${params.id}' must be 1-64 of A-Z a-z 0-9 _ - .`, {
        path: 'id',
      });
    const tag = params.tag === '' ? undefined : params.tag;
    const nameContains = params.nameContains === '' ? undefined : params.nameContains;
    if (tag === undefined && nameContains === undefined)
      return refuseAppearance(doc, COMMAND, 'APPEARANCE_RULE_INVALID', 'give a tag, a nameContains, or both', { path: 'tag' });
    const rule: AppearanceRule = {
      id: params.id,
      ...(tag !== undefined ? { tag } : {}),
      ...(nameContains !== undefined ? { nameContains } : {}),
      appearance: libraryCopy(entry, params.color),
    };
    const slice = appearanceSlice(doc);
    const rules = slice.rules ?? [];
    const at = rules.findIndex((existing) => existing.id === rule.id);
    const next = at < 0 ? [...rules, rule] : rules.map((existing, index) => (index === at ? rule : existing));
    const { matched, overridden } = ruleReach(doc, rule);
    const selector = [tag !== undefined ? `tag '${tag}'` : '', nameContains !== undefined ? `name ~ '${nameContains}'` : '']
      .filter((part) => part !== '')
      .join(' and ');
    return changed(
      { ...doc, appearance: { ...slice, rules: next } },
      `set_appearance_rule '${rule.id}' (${at < 0 ? 'added' : 'replaced'}, ${at < 0 ? next.length : at + 1} of ${next.length}): ${selector} -> ` +
        `'${entry.id}' ${describeAppearance(rule.appearance)}; matches ${matched} top-level entit${matched === 1 ? 'y' : 'ies'}` +
        (overridden > 0 ? `, ${overridden} of them keep their own override` : '') +
        '.',
      [],
    );
  },
});
