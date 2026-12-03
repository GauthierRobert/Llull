import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getPlantData } from '../../model';
import { refuse } from '../../commands/params';
import type { FilterArgs } from '../asks';
import { evaluateFilter } from '../evaluate';
import { selectSetMembers, selectSetOf } from '../selectSets';
import { MAX_IN_VALUES, MAX_TEXT } from '../model';

const NAME = 'apply_object_filter';
const MAX_LISTED = 5000;
const scalar = z.union([z.string().max(MAX_TEXT), z.number(), z.boolean(), z.null()]);

/**
 * @affects none (read-only)
 * @invariant matches are listed in plant.data.objectOrder; a filter reads the current document, so the answer is never stale
 * @failure unknown filter / select set -> DAT_FILTER_UNKNOWN / DAT_SELECT_SET_UNKNOWN; missing or surplus args -> DAT_FILTER_ARG_MISSING / DAT_FILTER_ARG_INVALID; document unchanged
 */
export const applyObjectFilter = defineCommand({
  name: NAME,
  description:
    'Apply a stored object filter (define_object_filter) to the plant objects and list the matches, or list the members of a select set (define_select_set). Read-only. ' +
    'filter = filter id (args answers the asks of an asking filter, { param: value }; an in operator takes a list); selectSet = a select set id instead; within = a select set id that restricts the candidates of filter ' +
    '(set selection: only objects in that set can match). Returns data = { ids, tags, count, truncated } (at most 5000 listed; count is the full number).',
  annotations: { readOnly: true },
  params: z.object({
    filter: z.string().optional().describe('Object filter id. Give exactly one of filter and selectSet.'),
    selectSet: z.string().optional().describe('Select set id to list.'),
    args: z
      .record(z.string(), z.union([scalar, z.array(scalar).max(MAX_IN_VALUES)]))
      .optional()
      .describe('Answers to the asks of an asking filter, { param: value }.'),
    within: z.string().optional().describe('Select set id: only its members are candidates (with filter).'),
  }),
  run: (doc, params): CommandResult => {
    if ((params.filter === undefined) === (params.selectSet === undefined))
      return refuse(doc, NAME, { code: 'DAT_FILTER_INVALID', message: 'give exactly one of filter and selectSet', paths: ['filter'] });
    let ids: string[];
    if (params.selectSet !== undefined) {
      const set = selectSetOf(doc, params.selectSet);
      if (set === undefined)
        return refuse(doc, NAME, { code: 'DAT_SELECT_SET_UNKNOWN', message: `no select set "${params.selectSet}"`, paths: ['selectSet'] });
      const members = selectSetMembers(doc, set);
      if (!members.ok) return refuse(doc, NAME, { code: members.code, message: members.message, paths: [members.path] });
      ids = members.ids;
    } else {
      let within: ReadonlySet<string> | undefined;
      if (params.within !== undefined) {
        const set = selectSetOf(doc, params.within);
        if (set === undefined)
          return refuse(doc, NAME, { code: 'DAT_SELECT_SET_UNKNOWN', message: `no select set "${params.within}"`, paths: ['within'] });
        const members = selectSetMembers(doc, set);
        if (!members.ok) return refuse(doc, NAME, { code: members.code, message: members.message, paths: ['within'] });
        within = new Set(members.ids);
      }
      const result = evaluateFilter(doc, params.filter as string, (params.args ?? {}) as FilterArgs, within);
      if (!result.ok) return refuse(doc, NAME, { code: result.code, message: result.message, paths: [result.path] });
      ids = result.ids;
    }
    const data = getPlantData(doc);
    const listed = ids.slice(0, MAX_LISTED);
    return {
      document: doc,
      summary: `${NAME}: ${ids.length} plant object(s) match ${params.filter !== undefined ? `filter ${params.filter}` : `select set ${params.selectSet}`}${params.within === undefined ? '' : ` within ${params.within}`}${ids.length > MAX_LISTED ? ` (first ${MAX_LISTED} listed)` : ''}.`,
      affected: [],
      data: { ids: listed, tags: listed.map((id) => data.objects[id]?.tag ?? ''), count: ids.length, truncated: ids.length > MAX_LISTED },
    };
  },
});
