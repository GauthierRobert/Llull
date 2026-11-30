/**
 * Layer management commands. Locked-layer policy: `execute` refuses every command that adds, changes or removes an entity on a layer locked in the
 * input document (`layerLock.ts`, LAYER_LOCKED, any caller). These commands carry `layerManagement` and are exempt; `set_entity_layer` also refuses
 * to move an entity OFF a locked layer by its own rule.
 */

import { type CadDocument, type Layer, DEFAULT_LAYER_ID } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { nextId } from '../../lib/id';
import { changed, noop } from '../noop';
import { isHexColor } from '../../lib/isHexColor';
import { replaceEntitiesById, replaceEntity } from '../entity/entityOps';
import {
  LINETYPE_NAMES,
  LINEWEIGHTS_MM,
  MAX_LINETYPE_SCALE,
  MIN_LINETYPE_SCALE,
  isLinetypeScale,
  isLineweightMm,
} from '../../model/layerStyle';
import { pruneLayerReferences } from './layerReferences';

const withLayer = (doc: CadDocument, layer: Layer): CadDocument => ({ ...doc, layers: { ...doc.layers, [layer.id]: layer } });

/**
 * @affects creates 1 new Layer; affected = [newLayerId]
 * @invariant new layer is visible, unlocked, appended to layerOrder once (a replay re-runs this step on the layers it carries: the id is already listed)
 * @failure empty name or non-#rrggbb color -> no-op, affected:[]
 */
export const addLayer = defineCommand({
  name: 'add_layer',
  description:
    'Create a new layer with the given name and append it to the layer order. ' +
    'Returns the new layer id in affected. The layer starts visible and unlocked.',
  params: z.object({
    name: z.string().describe('Human-readable name for the new layer, e.g. "Walls". Must be non-empty.'),
    color: z
      .string()
      .optional()
      .describe(
        'Optional hex color string #rrggbb for the layer, e.g. "#ff0000"; any other format is rejected. ' +
          'Used by the UI to tint layer contents. Omit to leave unset.',
      ),
  }),
  run: (doc, { name, color }): CommandResult => {
    const trimmed = name.trim();
    if (!trimmed) return noop(doc, 'add_layer requires a non-empty name.');
    if (color !== undefined && !isHexColor(color)) return noop(doc, `add_layer: color must be a #rrggbb hex string (got "${color}").`);
    const id = nextId('layer');
    const layer: Layer = { id, name: trimmed, visible: true, locked: false, ...(color !== undefined ? { color } : {}) };
    const layerOrder = doc.layerOrder.includes(id) ? doc.layerOrder : [...doc.layerOrder, id];
    return changed({ ...withLayer(doc, layer), layerOrder }, `Created layer ${id} ("${trimmed}").`, [id]);
  },
});

/**
 * @affects updates the given fields (name, visible, locked, color, linetype, lineweight, linetypeScale, plot) on the target layer; affected = [id]
 * @invariant fields not given, and entities, are unchanged; lineweight 'default' removes the field
 * @failure missing id, no field given, empty name, non-#rrggbb color, lineweight outside LINEWEIGHTS_MM or linetypeScale outside range -> no-op, affected:[]
 */
export const updateLayer = defineCommand({
  name: 'update_layer',
  annotations: { idempotent: true, layerManagement: true },
  description:
    'Change one or more properties of a layer: rename it (name), show or hide it (visible; hidden ' +
    'layers are not rendered), lock or unlock it (locked; every command that would add, change or delete an entity on a locked layer is refused with LAYER_LOCKED until ' +
    'the layer is unlocked), or tint it (color). Line style (what every entity on the layer without its own style draws with, see set_entity_style): ' +
    'linetype (continuous, dashed, hidden, center, phantom, dot, dashdot), lineweight (ISO width in mm: 0.13 0.18 0.25 0.35 0.5 0.7 1 1.4 2, or "default" for 0.25), ' +
    'linetypeScale (pattern multiplier, 0.001..1000; ISO pattern lengths in millimetres, e.g. dashed 12.7 on 6.35 off, converted to the document unit) and plot (false = leave the layer off sheets and plots). ' +
    'Give at least one field; fields not given are kept. Entities are not affected. ' +
    'Graceful no-op if the layer id does not exist, no field is given, the name is empty, the color is not #rrggbb or a style value is out of range.',
  params: z.object({
    id: z.string().describe('Id of the layer to change.'),
    name: z.string().describe('New display name for the layer. Must be non-empty.').optional(),
    visible: z.boolean().describe('true to make the layer visible; false to hide it.').optional(),
    locked: z.boolean().describe('true to lock the layer; false to unlock it.').optional(),
    color: z.string().describe('New layer tint as a hex string #rrggbb, e.g. "#ff0000"; any other format is rejected.').optional(),
    linetype: z.enum(LINETYPE_NAMES).describe('Layer linetype by name; continuous is a solid line.').optional(),
    lineweight: z
      .union([z.literal('default'), z.number()])
      .describe(`Layer line width in mm, one of ${LINEWEIGHTS_MM.join(', ')}; "default" clears it (0.25 mm).`)
      .optional(),
    linetypeScale: z
      .number()
      .describe(
        `Multiplier of the linetype pattern, ${MIN_LINETYPE_SCALE}..${MAX_LINETYPE_SCALE} (1 = the ISO millimetre pattern lengths).`,
      )
      .optional(),
    plot: z.boolean().describe('false keeps the layer off drawing sheets (it still shows in the model); true plots it.').optional(),
  }),
  run: (doc, { id, name, visible, locked, color, linetype, lineweight, linetypeScale, plot }): CommandResult => {
    const layer = doc.layers[id];
    if (!layer) return noop(doc, `No layer ${id} — update_layer is a no-op.`);
    const trimmed = name?.trim();
    if (trimmed === '') return noop(doc, 'update_layer requires a non-empty name.');
    if (color !== undefined && !isHexColor(color)) return noop(doc, `update_layer: color must be a #rrggbb hex string (got "${color}").`);
    if (typeof lineweight === 'number' && !isLineweightMm(lineweight))
      return noop(doc, `update_layer: lineweight must be one of ${LINEWEIGHTS_MM.join(', ')} mm or "default" (got ${lineweight}).`);
    if (linetypeScale !== undefined && !isLinetypeScale(linetypeScale))
      return noop(doc, `update_layer: linetypeScale must be ${MIN_LINETYPE_SCALE}..${MAX_LINETYPE_SCALE} (got ${linetypeScale}).`);
    const patch: Partial<Layer> = {
      ...(trimmed === undefined ? {} : { name: trimmed }),
      ...(visible === undefined ? {} : { visible }),
      ...(locked === undefined ? {} : { locked }),
      ...(color === undefined ? {} : { color }),
      ...(linetype === undefined ? {} : { linetype }),
      ...(typeof lineweight === 'number' && isLineweightMm(lineweight) ? { lineweight } : {}),
      ...(linetypeScale === undefined ? {} : { linetypeScale }),
      ...(plot === undefined ? {} : { plot }),
    };
    if (Object.keys(patch).length === 0 && lineweight !== 'default')
      return noop(
        doc,
        `update_layer: give at least one of name, visible, locked, color, linetype, lineweight, linetypeScale, plot for ${id}.`,
      );
    const { lineweight: _previous, ...rest } = layer;
    const next: Layer = { ...(lineweight === 'default' ? rest : layer), ...patch };
    if (JSON.stringify(next) === JSON.stringify(layer)) return noop(doc, `update_layer: layer ${id} already has these values; no-op.`);
    const changes = [...Object.entries(patch), ...(lineweight === 'default' ? [['lineweight', 'default']] : [])].map(
      ([field, value]) => `${field} = ${JSON.stringify(value)}`,
    );
    return changed(withLayer(doc, next), `Layer ${id} ("${layer.name}"): ${changes.join(', ')}.`, [id]);
  },
});

/**
 * @affects updates layerId on the target entity; affected = [entityId]
 * @invariant entity geometry is unchanged; entity.layerId ∈ doc.layers after the op
 * @failure missing entityId -> no-op; missing layerId -> no-op;
 *          entity's CURRENT layer is locked -> reject (locked-layer guard)
 */
export const setEntityLayer = defineCommand({
  name: 'set_entity_layer',
  annotations: { idempotent: true, layerManagement: true },
  description:
    'Move an entity to a different layer by updating its layerId. Graceful no-op if the entity or target layer does not exist. ' +
    'Rejected (graceful no-op) if the entity currently resides on a LOCKED layer — ' +
    'unlock the source layer first before reassigning its entities.',
  params: z.object({
    entityId: z.string().describe('Id of the entity to reassign to a different layer.'),
    layerId: z.string().describe('Id of the destination layer. Must exist in the document.'),
  }),
  run: (doc, { entityId, layerId }): CommandResult => {
    const entity = doc.entities[entityId];
    if (!entity) return noop(doc, `No entity ${entityId} — set_entity_layer is a no-op.`);
    const targetLayer = doc.layers[layerId];
    if (!targetLayer) return noop(doc, `No layer ${layerId} — set_entity_layer is a no-op.`);
    const sourceLayer = doc.layers[entity.layerId];
    if (sourceLayer?.locked)
      return noop(
        doc,
        `Entity ${entityId} is on locked layer ${entity.layerId} ("${sourceLayer.name}"). ` +
          `Unlock the source layer before reassigning its entities.`,
      );
    if (targetLayer.locked && layerId !== entity.layerId)
      return noop(doc, `Layer ${layerId} ("${targetLayer.name}") is locked: unlock it before moving ${entityId} onto it.`);
    return changed(
      replaceEntity(doc, { ...entity, layerId }),
      `Entity ${entityId}: moved from layer ${entity.layerId} to ${layerId} ("${targetLayer.name}").`,
      [entityId],
    );
  },
});

/**
 * @affects removes 1 layer from doc.layers and doc.layerOrder; affected = [id];
 *          all entities on the deleted layer are reassigned to DEFAULT_LAYER_ID
 * @invariant DEFAULT_LAYER_ID cannot be deleted; entity count is unchanged
 * @failure missing id -> no-op, affected:[]; id === DEFAULT_LAYER_ID -> no-op, affected:[]
 */
export const deleteLayer = defineCommand({
  name: 'delete_layer',
  annotations: { destructive: true, layerManagement: true },
  description:
    'Delete a layer by id. All entities that were on the deleted layer are automatically ' +
    'reassigned to the default layer (layer-default). The default layer cannot be deleted. ' +
    'Graceful no-op if the layer id does not exist.',
  params: z.object({
    id: z.string().describe('Id of the layer to delete. Must not be "layer-default" (the default layer). Must exist in the document.'),
  }),
  run: (doc, { id }): CommandResult => {
    if (id === DEFAULT_LAYER_ID) return noop(doc, `Cannot delete the default layer (${DEFAULT_LAYER_ID}).`);
    const layer = doc.layers[id];
    if (!layer) return noop(doc, `No layer ${id} — delete_layer is a no-op.`);
    const orphans = Object.values(doc.entities).filter((entity) => entity.layerId === id);
    const reassigned = replaceEntitiesById(
      doc,
      orphans.map((entity) => ({ ...entity, layerId: DEFAULT_LAYER_ID })),
    );
    return {
      document: {
        ...pruneLayerReferences(reassigned, id),
        layers: Object.fromEntries(Object.entries(doc.layers).filter(([lid]) => lid !== id)),
        layerOrder: doc.layerOrder.filter((lid) => lid !== id),
      },
      summary: `Deleted layer ${id} ("${layer.name}"). ` + `${orphans.length} entity(s) reassigned to default layer ${DEFAULT_LAYER_ID}.`,
      affected: [id],
    };
  },
});
