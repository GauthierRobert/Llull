/** Per-entity line style (EN11): own linetype / lineweight, or ByLayer. */

import type { Entity } from '../../model/types';
import { LINETYPE_NAMES, LINEWEIGHTS_MM, isLineweightMm } from '../../model/layerStyle';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed, noop } from '../noop';
import { replaceEntitiesById } from '../entity/entityOps';

/**
 * @affects sets / clears `linetype` and / or `lineweight` on each existing target; affected = changed ids
 * @invariant geometry, placement and colour are unchanged; 'bylayer' removes the field (the layer's value applies); a field not given is kept
 * @failure no style field given, unknown linetype, lineweight outside LINEWEIGHTS_MM, or no target id exists -> no-op, affected:[]
 */
export const setEntityStyle = defineCommand({
  name: 'set_entity_style',
  annotations: { idempotent: true },
  description:
    'Give entities their own line style, overriding their layer: linetype (continuous, dashed, hidden, center, phantom, dot, dashdot) and / or ' +
    'lineweight (ISO width in mm). Pass "bylayer" for either to drop the override so the layer value (update_layer) applies again. ' +
    'The 2D viewport draws the dashes and widths; export_dxf writes them (LTYPE table, group codes 6 and 370). Unknown ids are skipped and listed. ' +
    'Entities on a locked layer are refused like any edit.',
  params: z.object({
    entityIds: z.array(z.string()).min(1).describe('Ids of the entities to restyle, e.g. ["line-1.1"].'),
    linetype: z
      .enum([...LINETYPE_NAMES, 'bylayer'])
      .describe('Linetype name, or "bylayer" to follow the layer. Omit to keep the current one.')
      .optional(),
    lineweight: z
      .union([z.literal('bylayer'), z.number()])
      .describe(`Line width in mm, one of ${LINEWEIGHTS_MM.join(', ')}; or "bylayer". Omit to keep the current one.`)
      .optional(),
  }),
  run: (doc, { entityIds, linetype, lineweight }): CommandResult => {
    if (linetype === undefined && lineweight === undefined) return noop(doc, 'set_entity_style: give linetype and / or lineweight.');
    if (typeof lineweight === 'number' && !isLineweightMm(lineweight))
      return noop(doc, `set_entity_style: lineweight must be one of ${LINEWEIGHTS_MM.join(', ')} mm or "bylayer" (got ${lineweight}).`);
    const targets = [...new Set(entityIds)].filter((id) => Object.hasOwn(doc.entities, id));
    const missing = entityIds.filter((id) => !Object.hasOwn(doc.entities, id));
    if (targets.length === 0) return noop(doc, `set_entity_style: no entity found — missing: ${missing.join(', ')}.`);
    const restyled = targets.map((id): Entity => {
      const { linetype: ownType, lineweight: ownWeight, ...rest } = doc.entities[id] as Entity;
      const type = linetype === undefined ? ownType : linetype === 'bylayer' ? undefined : linetype;
      const weight = lineweight === undefined ? ownWeight : isLineweightMm(lineweight) ? lineweight : undefined;
      return {
        ...rest,
        ...(type === undefined ? {} : { linetype: type }),
        ...(weight === undefined ? {} : { lineweight: weight }),
      } as Entity;
    });
    if (restyled.every((entity, index) => JSON.stringify(entity) === JSON.stringify(doc.entities[targets[index] as string])))
      return noop(doc, `set_entity_style: ${targets.join(', ')} already ${targets.length === 1 ? 'has' : 'have'} these values; no-op.`);
    const parts = [
      `set_entity_style: ${targets.length} ${targets.length === 1 ? 'entity' : 'entities'} (${targets.join(', ')})`,
      ...(linetype === undefined ? [] : [`linetype ${linetype}`]),
      ...(lineweight === undefined ? [] : [`lineweight ${lineweight}`]),
    ];
    const tail = missing.length > 0 ? ` Missing ids skipped: ${missing.join(', ')}.` : '';
    return changed(replaceEntitiesById(doc, restyled), `${parts[0]}: ${parts.slice(1).join(', ')}.${tail}`, targets);
  },
});
