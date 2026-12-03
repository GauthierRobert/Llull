import { defineCommand, z } from '@core/commands/schema';
import { noop } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { getPlantData, withPlantData } from '../../model';
import { refuse } from '../../commands/params';
import { askSchema, conditionSchema } from '../schema';
import { fieldKnown, valueProblem } from '../conditions';
import { askConflict, asksOf, argsProblem } from '../asks';
import { getFilterStore } from '../evaluate';
import {
  COMPOUND_OPERATORS,
  validId,
  FILTER_KINDS,
  MAX_FILTERS,
  MAX_TEXT,
  type FilterAsk,
  type FilterCondition,
  type ObjectFilter,
  type ObjectFilterStore,
} from '../model';
import { compoundProblems } from '../validate';
import type { CadDocument } from '@core/model/types';

const NAME = 'define_object_filter';

/** The filter the parameters describe, or why they do not. */
function buildFilter(doc: CadDocument, params: z.infer<typeof paramsSchema>): ObjectFilter | string {
  const { id, name, kind } = params;
  const conditions = (params.conditions ?? []) as readonly FilterCondition[];
  const asks = (params.asks ?? []) as readonly FilterAsk[];
  for (const [index, condition] of conditions.entries()) {
    const problem = valueProblem(condition.op, condition.value);
    if (problem !== null) return `conditions[${index}]: ${problem}`;
    if (!fieldKnown(doc, condition.field))
      return `conditions[${index}].field: "${condition.field}" is no built-in field and no property of any class`;
  }
  if (kind === 'simple') {
    if (conditions.length === 0 || asks.length > 0 || params.operator !== undefined || params.filterIds !== undefined)
      return 'a simple filter has conditions (at least one) and nothing else';
    return { id, name, kind, conditions };
  }
  if (kind === 'asking') {
    if (asks.length === 0 || params.operator !== undefined || params.filterIds !== undefined)
      return 'an asking filter has asks (at least one), optional conditions and nothing else';
    const names = new Set<string>();
    for (const [index, ask] of asks.entries()) {
      if (names.has(ask.param)) return `asks[${index}].param: "${ask.param}" is asked twice`;
      names.add(ask.param);
      if (ask.op === 'exists') return `asks[${index}].op: exists takes no answer; use it in a condition`;
      if (!fieldKnown(doc, ask.field)) return `asks[${index}].field: "${ask.field}" is no built-in field and no property of any class`;
    }
    return { id, name, kind, conditions, asks };
  }
  const members = params.filterIds ?? [];
  if (params.operator === undefined || conditions.length > 0 || asks.length > 0)
    return 'a compound filter has operator and filterIds and no conditions or asks';
  if (params.operator === 'not' ? members.length !== 1 : members.length < 2)
    return `${params.operator} takes ${params.operator === 'not' ? 'exactly one' : 'at least two'} filter id(s)`;
  if (new Set(members).size !== members.length) return 'filterIds lists a filter twice';
  return { id, name, kind, operator: params.operator, filterIds: members };
}

const paramsSchema = z.object({
  id: z.string().describe('Filter id: a letter, then letters, digits, _ or - (at most 64), e.g. "hot-pumps".'),
  name: z.string().min(1).max(MAX_TEXT).describe('Display name.'),
  kind: z
    .enum(FILTER_KINDS)
    .describe(
      'simple: all conditions must hold. asking: conditions plus asks whose values are given at apply time (args). compound: and / or / not of other filters by id.',
    ),
  conditions: z.array(conditionSchema).max(50).optional().describe('simple / asking: the conditions (all must hold).'),
  asks: z
    .array(askSchema)
    .max(50)
    .optional()
    .describe('asking: the questions { param, field, op, prompt? }; apply_object_filter args answers each param.'),
  operator: z
    .enum(COMPOUND_OPERATORS)
    .optional()
    .describe('compound: and (all members), or (any member), not (the one member must not match).'),
  filterIds: z
    .array(z.string())
    .max(50)
    .optional()
    .describe('compound: ids of existing filters (not: exactly one; and / or: at least two).'),
  replace: z.boolean().optional().describe('Overwrite a filter with the same id but other content. Default false.'),
});

/**
 * @affects plant.data.objectFilters.filters[id] (+1, or replaced) as ONE step
 * @invariant references are by id; a compound never contains itself and is at most 16 deep; every select set that uses the filter still gets exactly its asks answered
 * @failure bad id / shape / unknown field -> DAT_FILTER_INVALID; unknown member -> DAT_FILTER_UNKNOWN; id taken -> DAT_FILTER_EXISTS; a set would break -> DAT_FILTER_IN_USE; document unchanged
 */
export const defineObjectFilter = defineCommand({
  name: NAME,
  description:
    'Store a named object filter over the plant objects (S3D simple / asking / compound filters). Conditions test a plant class property (Diameter, Material, ...) or a built-in field: ' +
    'class (the class or any ancestor), kind (model object category: equipment, pipe, ...), tag, hierarchy (path prefix S1/P1/U10), system (code or name of a system node above the object), ' +
    'space (name or id of a space whose volume holds the object centre), discipline (owner from set_discipline_owner); ops eq ne lt le gt ge in contains starts_with exists. ' +
    'kind simple = all conditions; asking = the asks { param, field, op, prompt } get their values at apply time; compound = and / or / not over filterIds (existing filters, acyclic, at most 16 deep). ' +
    'A filter is evaluated against the document on every use (apply_object_filter), so it never goes stale. An id that exists is refused unless replace is true (identical content is a no-op). ' +
    'Returns data = { id, kind, replaced, asks [param names] }. Next: apply_object_filter, define_select_set.',
  params: paramsSchema,
  run: (doc, params): CommandResult => {
    if (!validId(params.id))
      return refuse(doc, NAME, {
        code: 'DAT_FILTER_INVALID',
        message: `id "${params.id.slice(0, 80)}" must start with a letter and use letters, digits, _ or - (at most 64), and not be constructor, __proto__ or prototype`,
        paths: ['id'],
      });
    const store = getFilterStore(doc);
    const built = buildFilter(doc, params);
    if (typeof built === 'string')
      return refuse(doc, NAME, {
        code: 'DAT_FILTER_INVALID',
        message: built,
        paths: [built.startsWith('conditions') ? 'conditions' : built.startsWith('asks') ? 'asks' : 'kind'],
      });
    const existing = Object.hasOwn(store.filters, params.id) ? store.filters[params.id] : undefined;
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(built))
      return noop(doc, `${NAME}: filter ${params.id} is already defined with this content.`);
    if (existing !== undefined && params.replace !== true)
      return refuse(doc, NAME, {
        code: 'DAT_FILTER_EXISTS',
        message: `filter ${params.id} exists with other content`,
        paths: ['id'],
        ids: [params.id],
      });
    if (existing === undefined && store.filterOrder.length >= MAX_FILTERS)
      return refuse(doc, NAME, { code: 'DAT_FILTER_INVALID', message: `at most ${MAX_FILTERS} filters`, paths: ['id'] });
    if (built.kind === 'compound') {
      const missing = built.filterIds.find((member) => !Object.hasOwn(store.filters, member) && member !== built.id);
      if (missing !== undefined)
        return refuse(doc, NAME, {
          code: 'DAT_FILTER_UNKNOWN',
          message: `no object filter "${missing}"`,
          paths: ['filterIds'],
          ids: [missing],
        });
    }
    const next: ObjectFilterStore = {
      ...store,
      filters: { ...store.filters, [built.id]: built },
      filterOrder: existing === undefined ? [...store.filterOrder, built.id] : store.filterOrder,
    };
    const structure = compoundProblems(next.filters);
    if (structure.length > 0)
      return refuse(doc, NAME, { code: 'DAT_FILTER_INVALID', message: structure[0] as string, paths: ['filterIds'], ids: [params.id] });
    const conflict = askConflict(next);
    if (conflict !== null)
      return refuse(doc, NAME, { code: 'DAT_FILTER_INVALID', message: conflict, paths: ['filterIds'], ids: [params.id] });
    for (const set of Object.values(next.selectSets)) {
      if (set.source.kind !== 'filter') continue;
      const broken = argsProblem(next, set.source.filterId, set.source.args);
      if (broken !== null && !broken.ok)
        return refuse(doc, NAME, {
          code: 'DAT_FILTER_IN_USE',
          message: `select set ${set.id} uses this filter and would no longer be answered: ${broken.message}`,
          paths: ['id'],
          ids: [set.id],
        });
    }
    const data = getPlantData(doc);
    return {
      document: withPlantData(doc, { ...data, objectFilters: next }),
      summary: `${NAME}: ${existing === undefined ? 'defined' : 'replaced'} ${built.kind} filter ${built.id} "${built.name}"${built.kind === 'compound' ? ` (${built.operator} of ${built.filterIds.join(', ')})` : ` (${built.conditions.length} condition(s)${built.kind === 'asking' ? `, ${built.asks.length} ask(s)` : ''})`}.`,
      affected: [built.id],
      data: { id: built.id, kind: built.kind, replaced: existing !== undefined, asks: asksOf(next, built.id).map((ask) => ask.param) },
    };
  },
});
