/** remove_appearance_rule — delete one document appearance rule (set_appearance_rule). */

import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed } from '../noop';
import { refuseAppearance } from './refusal';
import { appearanceSlice } from './setAppearanceRule';

const COMMAND = 'remove_appearance_rule';

/**
 * @affects appearance.rules (the rule removed; the others keep their order)
 * @failure unknown rule id -> no-op with APPEARANCE_RULE_NOT_FOUND
 */
export const removeAppearanceRule = defineCommand({
  name: COMMAND,
  description:
    'Delete a document appearance rule (set_appearance_rule) by id; the entities it matched fall back to the next matching rule or their ' +
    'material appearance. list_appearances lists the rules. Refusal: error.code APPEARANCE_RULE_NOT_FOUND.',
  params: z.object({ id: z.string().describe('Id of the rule to delete (list_appearances shows them).') }),
  run: (doc, params): CommandResult => {
    const slice = appearanceSlice(doc);
    const rules = slice.rules ?? [];
    if (!rules.some((rule) => rule.id === params.id))
      return refuseAppearance(
        doc,
        COMMAND,
        'APPEARANCE_RULE_NOT_FOUND',
        `no appearance rule '${params.id}'${rules.length > 0 ? ` (rules: ${rules.map((rule) => rule.id).join(', ')})` : ''}`,
        { ids: [params.id], path: 'id' },
      );
    const next = rules.filter((rule) => rule.id !== params.id);
    const { rules: _removed, ...rest } = slice;
    return changed(
      { ...doc, appearance: next.length === 0 ? rest : { ...rest, rules: next } },
      `remove_appearance_rule '${params.id}': ${next.length} rule${next.length === 1 ? '' : 's'} left.`,
      [],
    );
  },
});
