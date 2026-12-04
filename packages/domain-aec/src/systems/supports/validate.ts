/** Schema of `doc.systems.supports` for load-time validation: shape, order lists, support -> template references. Dangling runs / members are kept (check_supports reports them). */

import { own } from '../shared/own';
import { z } from '@core/commands/schema';
import { appendAll } from '@lib/appendAll';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { catalogSchema, ruleSchema } from './catalogCommands';
import { DESIGNED_FRAMES, DESIGNED_MAX_MM, MAX_TRAPEZE_LOADS, MOUNTINGS, RESTRAINTS, SLOT_ROLES } from './model';
import { referenceSchema } from './reference';

const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);

const trapezeSchema = z.object({
  id: z.string(),
  mark: z.string().min(1),
  strut: z.string().min(1),
  spanMm: z.number().positive().finite(),
  mounting: z.enum(MOUNTINGS),
  services: z
    .array(
      z.object({
        kind: z.enum(['pipe', 'duct', 'tray']).optional(),
        runId: z.string(),
        alongMm: z.number().nonnegative().finite(),
        loadN: z.number().nonnegative().finite().optional(),
        kgPerM: z.number().nonnegative().finite().optional(),
      }),
    )
    .min(1),
  pointLoads: z.array(
    z.object({ positionMm: z.number().finite(), loadN: z.number().nonnegative().finite(), label: z.string().optional() }),
  ),
  firstOffsetMm: z.number().finite().optional(),
  overhangMm: z.number().nonnegative().finite().optional(),
  connectorType: z.string().optional(),
  connectorDiameter: z.string().optional(),
  structureType: z.string().optional(),
  memberId: z.string().optional(),
  reference: referenceSchema.optional(),
});

const designedDimension = z.number().positive().max(DESIGNED_MAX_MM);

const designedSchema = z.object({
  id: z.string(),
  mark: z.string().min(1),
  runId: z.string(),
  alongMm: z.number().nonnegative().max(1e9),
  frame: z.enum(DESIGNED_FRAMES),
  section: z.string().min(1),
  widthMm: designedDimension.optional(),
  heightMm: designedDimension.optional(),
  guideHeightMm: designedDimension.optional(),
  armMm: designedDimension.optional(),
  eccentricityMm: z.number().min(-DESIGNED_MAX_MM).max(DESIGNED_MAX_MM).optional(),
  side: z.enum(['left', 'right']).optional(),
  base: referenceSchema,
});

const sliceSchema = z.object({
  version: z.literal(1),
  catalogs: record(catalogSchema),
  catalogOrder: z.array(z.string()),
  assemblies: record(
    z.object({
      id: z.string(),
      slots: z.array(z.object({ role: z.enum(SLOT_ROLES), componentType: z.string().min(1) })).min(1),
      restraint: z.enum(RESTRAINTS),
      rule: ruleSchema.optional(),
    }),
  ),
  assemblyOrder: z.array(z.string()),
  supports: record(
    z.object({
      id: z.string(),
      mark: z.string().min(1),
      runId: z.string(),
      alongMm: z.number().nonnegative().finite(),
      memberId: z.string().optional(),
      reference: referenceSchema.optional(),
      assemblyId: z.string().optional(),
      byRule: z.boolean(),
    }),
  ),
  supportOrder: z.array(z.string()),
  trapezes: record(trapezeSchema).optional(),
  trapezeOrder: z.array(z.string()).optional(),
  designed: record(designedSchema).optional(),
  designedOrder: z.array(z.string()).optional(),
});

type Slice = z.infer<typeof sliceSchema>;

/** Errors of the designed supports: unique marks, id prefix and the dimensions each frame needs or refuses. */
function designedErrors(slice: Slice, root: string): string[] {
  const errors: string[] = [];
  const marks = new Set<string>();
  for (const designed of Object.values(slice.designed ?? {})) {
    if (marks.has(designed.mark)) errors.push(`${root}.designed.${designed.id}.mark: ${designed.mark} is used twice`);
    marks.add(designed.mark);
    const path = `${root}.designed.${designed.id}`;
    if (!/^hdsg-/.test(designed.id)) errors.push(`${path}: designed support ids start with hdsg-`);
    const goal = designed.frame !== 'cantilever';
    if (designed.frame === 'box_frame' && designed.heightMm === undefined) errors.push(`${path}.heightMm: box_frame needs heightMm`);
    if (designed.frame !== 'box_frame' && designed.heightMm !== undefined) errors.push(`${path}.heightMm: only a box frame has one`);
    if (designed.frame === 'i_frame' && designed.guideHeightMm === undefined)
      errors.push(`${path}.guideHeightMm: i_frame needs guideHeightMm`);
    if (designed.frame !== 'i_frame' && designed.guideHeightMm !== undefined) errors.push(`${path}.guideHeightMm: only an I frame has one`);
    if (goal && designed.widthMm === undefined) errors.push(`${path}.widthMm: ${designed.frame} needs widthMm`);
    if (designed.frame === 'cantilever' && designed.armMm === undefined) errors.push(`${path}.armMm: cantilever needs armMm`);
    if (designed.frame === 'cantilever' && (designed.widthMm !== undefined || designed.eccentricityMm !== undefined))
      errors.push(`${path}: widthMm / eccentricityMm are not for a cantilever`);
    if (goal && (designed.armMm !== undefined || designed.side !== undefined)) errors.push(`${path}: armMm / side are for a cantilever`);
    if (designed.frame !== 't_post' && designed.eccentricityMm !== undefined) errors.push(`${path}.eccentricityMm: only a T post has one`);
  }
  return errors;
}

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.supports';
  const errors = [
    ...orderErrors(root, 'catalog', slice.catalogs, slice.catalogOrder),
    ...orderErrors(root, 'assembly', slice.assemblies, slice.assemblyOrder).map((error) => error.replace('assemblys', 'assemblies')),
    ...orderErrors(root, 'support', slice.supports, slice.supportOrder),
    ...orderErrors(root, 'trapeze', slice.trapezes ?? {}, slice.trapezeOrder ?? []),
    ...orderErrors(root, 'designed', slice.designed ?? {}, slice.designedOrder ?? []).map((error) =>
      error.replace('designeds', 'designed'),
    ),
  ];
  for (const support of Object.values(slice.supports)) {
    if (!support.byRule && (support.assemblyId === undefined || own(slice.assemblies, support.assemblyId) === undefined))
      errors.push(`${root}.supports.${support.id}.assemblyId: assembly ${support.assemblyId ?? '(none)'} does not exist`);
    if (!/^hsup-/.test(support.id)) errors.push(`${root}.supports.${support.id}: support ids start with hsup-`);
    if (support.memberId !== undefined && support.reference !== undefined)
      errors.push(`${root}.supports.${support.id}: memberId and reference are exclusive`);
  }
  for (const trapeze of Object.values(slice.trapezes ?? {})) {
    if (!/^htrp-/.test(trapeze.id)) errors.push(`${root}.trapezes.${trapeze.id}: trapeze ids start with htrp-`);
    if (trapeze.memberId !== undefined && trapeze.reference !== undefined)
      errors.push(`${root}.trapezes.${trapeze.id}: memberId and reference are exclusive`);
    if (trapeze.services.length + trapeze.pointLoads.length > MAX_TRAPEZE_LOADS)
      errors.push(`${root}.trapezes.${trapeze.id}: too many loads`);
  }
  appendAll(errors, designedErrors(slice, root));
  return errors;
}

/** Errors of the raw `systems.supports` value (empty when absent or valid). */
export function supportsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.supports');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}
