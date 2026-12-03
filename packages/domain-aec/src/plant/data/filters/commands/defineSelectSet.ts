import { defineCommand, z } from '@core/commands/schema';
import { noop } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { getPlantData, withPlantData } from '../../model';
import { objectByRef } from '../../registry';
import { refuse } from '../../commands/params';
import { argsProblem, type FilterArgs } from '../asks';
import { getFilterStore } from '../evaluate';
import { validId, MAX_FILTERS, MAX_IN_VALUES, MAX_SELECT_SETS, MAX_SET_OBJECTS, MAX_TEXT, type SelectSet } from '../model';

const NAME = 'define_select_set';
const scalar = z.union([z.string().max(MAX_TEXT), z.number(), z.boolean(), z.null()]);

/**
 * @affects plant.data.objectFilters.selectSets[id] (+1, or replaced) as ONE step
 * @invariant a select set holds plant object ids (fixed) or a filter id with its answers (evaluated at every read); unassign_plant_object removes a fixed member
 * @failure bad id / both or neither of objects and filter -> DAT_SELECT_SET_INVALID; unknown object / filter -> DAT_OBJECT_UNKNOWN / DAT_FILTER_UNKNOWN; id taken -> DAT_SELECT_SET_EXISTS; document unchanged
 */
export const defineSelectSet = defineCommand({
  name: NAME,
  description:
    'Store a named select set of plant objects (S3D select set), referenced later by id (apply_object_filter selectSet / within). Give exactly one of objects (plant object ids or tags: a fixed set; ' +
    'unassign_plant_object removes a member) or filter (an object filter id, with args when it asks: a live set re-evaluated at every read). ' +
    'An id that exists is refused unless replace is true (identical content is a no-op). Returns data = { id, source, count }. Next: apply_object_filter { selectSet }.',
  params: z.object({
    id: z.string().describe('Select set id: a letter, then letters, digits, _ or - (at most 64).'),
    name: z.string().min(1).max(MAX_TEXT).describe('Display name.'),
    objects: z.array(z.string()).max(MAX_SET_OBJECTS).optional().describe('Fixed set: plant object ids (plantobj-3.1) or tags.'),
    filter: z.string().optional().describe('Live set: the id of an object filter.'),
    args: z
      .record(z.string(), z.union([scalar, z.array(scalar).max(MAX_IN_VALUES)]))
      .optional()
      .describe('Live set: answers to the asks of the filter.'),
    replace: z.boolean().optional().describe('Overwrite a select set with the same id but other content. Default false.'),
  }),
  run: (doc, params): CommandResult => {
    const invalid = (message: string, path: string): CommandResult =>
      refuse(doc, NAME, { code: 'DAT_SELECT_SET_INVALID', message, paths: [path] });
    if (!validId(params.id))
      return invalid(
        `id "${params.id.slice(0, 80)}" must start with a letter and use letters, digits, _ or - (at most 64), and not be constructor, __proto__ or prototype`,
        'id',
      );
    if ((params.objects === undefined) === (params.filter === undefined))
      return invalid('give exactly one of objects and filter', 'objects');
    if (params.objects !== undefined && params.args !== undefined) return invalid('args belong to a filter set', 'args');
    const store = getFilterStore(doc);
    const data = getPlantData(doc);
    let source: SelectSet['source'];
    if (params.objects !== undefined) {
      const ids = new Set<string>();
      for (const [index, reference] of params.objects.entries()) {
        const object = objectByRef(data, reference);
        if (object === null || object === 'ambiguous')
          return refuse(doc, NAME, {
            code: 'DAT_OBJECT_UNKNOWN',
            message: object === null ? `no plant object "${reference}"` : `tag "${reference}" exists in several scopes: pass the id`,
            paths: [`objects[${index}]`],
          });
        ids.add(object.id);
      }
      source = { kind: 'objects', objectIds: data.objectOrder.filter((id) => ids.has(id)) };
    } else {
      const filterId = params.filter as string;
      if (!Object.hasOwn(store.filters, filterId))
        return refuse(doc, NAME, {
          code: 'DAT_FILTER_UNKNOWN',
          message: `no object filter "${filterId}"`,
          paths: ['filter'],
          ids: [filterId],
        });
      const args = (params.args ?? {}) as FilterArgs;
      const problem = argsProblem(store, filterId, args);
      if (problem !== null && !problem.ok)
        return refuse(doc, NAME, { code: problem.code, message: problem.message, paths: [problem.path] });
      source = { kind: 'filter', filterId, args: args as Extract<SelectSet['source'], { kind: 'filter' }>['args'] };
    }
    const built: SelectSet = { id: params.id, name: params.name, source };
    const existing = Object.hasOwn(store.selectSets, params.id) ? store.selectSets[params.id] : undefined;
    if (existing !== undefined && JSON.stringify(existing) === JSON.stringify(built))
      return noop(doc, `${NAME}: select set ${params.id} is already defined with this content.`);
    if (existing !== undefined && params.replace !== true)
      return refuse(doc, NAME, {
        code: 'DAT_SELECT_SET_EXISTS',
        message: `select set ${params.id} exists with other content`,
        paths: ['id'],
        ids: [params.id],
      });
    if (existing === undefined && store.selectSetOrder.length >= MAX_SELECT_SETS)
      return invalid(`at most ${MAX_SELECT_SETS} select sets (filters: ${MAX_FILTERS})`, 'id');
    return {
      document: withPlantData(doc, {
        ...data,
        objectFilters: {
          ...store,
          selectSets: { ...store.selectSets, [built.id]: built },
          selectSetOrder: existing === undefined ? [...store.selectSetOrder, built.id] : store.selectSetOrder,
        },
      }),
      summary: `${NAME}: ${existing === undefined ? 'defined' : 'replaced'} select set ${built.id} "${built.name}" (${source.kind === 'objects' ? `${source.objectIds.length} fixed object(s)` : `filter ${source.filterId}`}).`,
      affected: [built.id],
      data: { id: built.id, source: source.kind, count: source.kind === 'objects' ? source.objectIds.length : null },
    };
  },
});
