/** Slab build-ups (slab type and composition, S3P-STR-06): structure, screed, insulation, membranes, finishes, listed from the top face down. */

import type { SlabElement, SlabLayer, SlabLayerFunction } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z } from '@core/commands/schema';
import { getBuilding, withElement } from '../model';
import { commitBuilding } from '../evaluate/evaluateElements';
import { noop } from '@core/commands/noop';
import { isPositiveNumber } from '@lib/isFiniteNumber';
import { isRecord } from '@lib/isRecord';

export const SLAB_LAYER_FUNCTIONS = [
  'structure',
  'screed',
  'insulation',
  'membrane',
  'finish',
] as const satisfies ReadonlyArray<SlabLayerFunction>;

/** Bounds shared by the commands and the load validation. */
export const SLAB_LAYERS_MAX = 12;
export const SLAB_TYPE_MAX_LENGTH = 60;

/** The `layers` parameter of add_slab / set_slab_layers. */
export const slabLayersSchema = z
  .array(
    z.object({
      material: z.string().describe('Layer material name, e.g. "concrete C30/37", "cement screed", "EPS 100".'),
      thickness: z.number().describe('Layer thickness in document units (> 0).'),
      function: z.enum(SLAB_LAYER_FUNCTIONS).optional().describe('Role of the layer. Default "structure".'),
    }),
  )
  .describe(
    `Build-up from the TOP face down (1-${SLAB_LAYERS_MAX} layers), e.g. [{material:"floor finish",thickness:10,function:"finish"},{material:"cement screed",thickness:60,function:"screed"},{material:"EPS",thickness:80,function:"insulation"},{material:"concrete",thickness:200,function:"structure"}]. The slab thickness becomes the sum and its material the first structure layer's.`,
  );

/** @failure malformed layer list -> reason string */
export function parseSlabLayers(value: unknown): SlabLayer[] | string {
  if (!Array.isArray(value) || value.length < 1 || value.length > SLAB_LAYERS_MAX)
    return `layers must be a list of 1-${SLAB_LAYERS_MAX} { material, thickness, function }`;
  const layers: SlabLayer[] = [];
  for (const raw of value as unknown[]) {
    if (!isRecord(raw)) return 'each layer must be an object { material, thickness, function }';
    const layer = raw as Partial<Record<keyof SlabLayer, unknown>>;
    const role = layer.function ?? 'structure';
    if (
      typeof layer.material !== 'string' ||
      layer.material.trim() === '' ||
      !isPositiveNumber(layer.thickness) ||
      !SLAB_LAYER_FUNCTIONS.includes(role as SlabLayerFunction)
    )
      return `each layer needs a material, a thickness > 0 and a function (${SLAB_LAYER_FUNCTIONS.join(', ')})`;
    layers.push({ material: layer.material.trim(), thickness: layer.thickness, function: role as SlabLayerFunction });
  }
  return layers;
}

/** Structural material of a build-up: the first structure layer, else the thickest layer. */
function structuralMaterial(layers: ReadonlyArray<SlabLayer>): string {
  const structure = layers.find((layer) => layer.function === 'structure');
  const thickest = [...layers].sort((a, b) => b.thickness - a.thickness)[0];
  return (structure ?? thickest)?.material ?? 'concrete';
}

/** The slab fields a build-up sets: total thickness, structural material, the layers. */
export function layeredFields(layers: ReadonlyArray<SlabLayer>): Pick<SlabElement, 'thickness' | 'material' | 'layers'> {
  return { thickness: layers.reduce((sum, layer) => sum + layer.thickness, 0), material: structuralMaterial(layers), layers: [...layers] };
}

/** One line per layer for a summary, e.g. "10 floor finish + 200 concrete". */
export const layersText = (layers: ReadonlyArray<SlabLayer>): string =>
  layers.map((layer) => `${layer.thickness} ${layer.material}`).join(' + ');

/**
 * @affects the slabs' type, build-up, total thickness and structural material; the evaluated body keeps its top face and grows downward
 * @invariant slab.thickness = sum of the layer thicknesses; quantities are reported per layer material; IFC gets an IfcMaterialLayerSet
 * @failure unknown slab / malformed layers / type too long -> no-op
 */
export const setSlabLayers = defineCommand({
  name: 'set_slab_layers',
  description:
    'Give slabs a type and a layered composition (like set_wall_layers for walls): slabType is a free label (e.g. "slab on grade", "composite deck") and layers are listed from the TOP face down, ' +
    'each { material, thickness, function: structure | screed | insulation | membrane | finish }. The slab thickness becomes the sum (the top face stays at level elevation + offset, the body grows downward), ' +
    'its material the first structure layer; quantity_takeoff reports area and volume per layer material; IFC gets an IfcMaterialLayerSet. layers: null removes the build-up (the thickness stays); slabType: null removes the label.',
  params: z.object({
    slabIds: z.array(z.string()).describe('Ids of existing slabs (e.g. ["slab-1"]).'),
    slabType: z
      .string()
      .max(SLAB_TYPE_MAX_LENGTH)
      .nullable()
      .optional()
      .describe(`Type label, up to ${SLAB_TYPE_MAX_LENGTH} characters; null removes it. Omit to keep the current one.`),
    layers: slabLayersSchema
      .nullable()
      .optional()
      .describe('The build-up (see its items), or null to remove it. Omit to keep the current one.'),
  }),
  run: (doc, { slabIds, slabType, layers }): CommandResult => {
    const building = getBuilding(doc);
    const unique = [...new Set(slabIds)];
    const slabs = unique.map((id) => building.elements[id]).filter((element): element is SlabElement => element?.category === 'slab');
    if (slabs.length === 0 || slabs.length !== unique.length) return noop(doc, 'set_slab_layers failed: slabIds must list existing slabs.');
    if (slabType === undefined && layers === undefined) return noop(doc, 'set_slab_layers failed: give slabType and / or layers.');
    const parsed = layers === undefined || layers === null ? layers : parseSlabLayers(layers);
    if (typeof parsed === 'string') return noop(doc, `set_slab_layers failed: ${parsed}.`);
    let next = building;
    for (const slab of slabs) {
      const { layers: oldLayers, slabType: oldType, ...rest } = slab;
      const type = slabType === undefined ? oldType : slabType;
      const kept = parsed === undefined ? oldLayers : (parsed ?? undefined);
      next = withElement(next, {
        ...rest,
        ...(type === undefined || type === null || type.trim() === '' ? {} : { slabType: type.trim() }),
        ...(kept === undefined ? {} : parsed === undefined ? { layers: kept } : layeredFields(kept)),
      });
    }
    const marks = slabs.map((slab) => slab.mark).join(', ');
    const text =
      parsed === undefined
        ? `Set the type of ${marks}${slabType === null ? ' (removed)' : ` to "${slabType}"`}.`
        : parsed === null
          ? `Removed the build-up of ${marks}${slabType === undefined ? '' : slabType === null ? ' and its type' : `; type "${slabType}"`}.`
          : `Set a ${parsed.length}-layer build-up (${layeredFields(parsed).thickness} total: ${layersText(parsed)}) on ${marks}${slabType === undefined || slabType === null ? '' : `, type "${slabType}"`}.`;
    return commitBuilding(
      doc,
      next,
      slabs.map((slab) => slab.id),
      text,
    );
  },
});
