import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { commitBuilding } from '../../../building/evaluate/evaluateElements';
import { getBuilding, resolveLevel, withElement } from '../../../building/model';
import { createVessel, vesselData, vesselShape } from '../commands/addVessel';
import { placementNote } from '../commands/frameInput';
import { refuse } from '../model';

const filterVesselParams = z.object({
  ...vesselShape,
  orientation: z
    .enum(['vertical', 'horizontal'])
    .describe('vertical: axis along +Z, heads bottom / top. horizontal: axis along the local X, heads left / right.'),
  filterType: z
    .enum(['filter', 'strainer', 'coalescer', 'separator_filter'])
    .optional()
    .describe('Kind of filter vessel, kept in the default name. Default "filter".'),
});

/**
 * @affects creates 1 equipment element (plant template 'vessel', as add_vessel) plus derived revolutions / boxes on layer Q-EQPM tagged element:<id>
 * @invariant identical geometry, weights, nozzles and checks to add_vessel; only the default name differs ("<filter type> <tag>"); filter elements and baskets are not modelled
 * @failure as add_vessel: duplicate tag, thickness <= allowance, missing / invalid head, support not suiting the orientation -> coded refusal with the param path
 */
export const addFilterVessel = defineCommand({
  name: 'add_filter_vessel',
  description:
    'Create a filter, strainer, coalescer or filter-separator vessel (equipment element with a tag): exactly add_vessel (same shell, heads, support, design data, nozzles with add_nozzle, weights, ' +
    'checks and datasheet) with filterType naming it (default name "<filterType> <tag>" unless name is given). The internals (cartridges, baskets, elements) are not modelled; add them as ' +
    'design.internals lumped masses. Dimensions are INSIDE diameter and tangent-to-tangent length in document units; thicknesses are nominal and include the corrosion allowance. ' +
    'Returns elementId, tag, orientation, bottom / top tangent elevations (vertical) or axisElevation (horizontal), defaulted[], weightKg, size, ports, filterType.',
  params: filterVesselParams,
  run: (doc, params): CommandResult => {
    const resolution = resolveLevel(doc, getBuilding(doc), params.levelId);
    if (!resolution.ok) return refuse(doc, 'add_filter_vessel', 'EQP_PARAM_INVALID', resolution.reason, [], ['levelId']);
    const filterType = params.filterType ?? 'filter';
    const named = { ...params, name: params.name ?? `${filterType.replace('_', ' ')} ${params.tag}` };
    const created = createVessel(doc, resolution.building, resolution.level.id, named, 'add_filter_vessel');
    if (!created.ok) return created.result;
    const { element, template, defaulted } = created;
    return commitBuilding(
      doc,
      withElement(resolution.building, element),
      [element.id],
      `add_filter_vessel: ${element.mark} "${element.name}" (${element.id}) ${filterType} ${template.orientation} vessel ID ${template.insideDiameter} x ${template.tangentLength} T/T, ` +
        `${template.support.type} support, ${element.weight.toFixed(1)} kg operating${defaulted.length > 0 ? `; defaults: ${defaulted.join(', ')}` : ''}.${placementNote(created.placed)}`,
      { ...vesselData(resolution.building, created, params.angleConvention ?? 'north_cw'), filterType },
    );
  },
});
