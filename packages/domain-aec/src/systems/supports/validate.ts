/** Schema of `doc.systems.supports` for load-time validation: shape, order lists, support -> template references. Dangling runs / members are kept (check_supports reports them). */

import { own } from '../shared/own';
import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { catalogSchema, ruleSchema } from './catalogCommands';
import { RESTRAINTS, SLOT_ROLES } from './model';

const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);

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
      assemblyId: z.string().optional(),
      byRule: z.boolean(),
    }),
  ),
  supportOrder: z.array(z.string()),
});

type Slice = z.infer<typeof sliceSchema>;

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.supports';
  const errors = [
    ...orderErrors(root, 'catalog', slice.catalogs, slice.catalogOrder),
    ...orderErrors(root, 'assembly', slice.assemblies, slice.assemblyOrder).map((error) => error.replace('assemblys', 'assemblies')),
    ...orderErrors(root, 'support', slice.supports, slice.supportOrder),
  ];
  for (const support of Object.values(slice.supports)) {
    if (!support.byRule && (support.assemblyId === undefined || own(slice.assemblies, support.assemblyId) === undefined))
      errors.push(`${root}.supports.${support.id}.assemblyId: assembly ${support.assemblyId ?? '(none)'} does not exist`);
    if (!/^hsup-/.test(support.id)) errors.push(`${root}.supports.${support.id}: support ids start with hsup-`);
  }
  return errors;
}

/** Errors of the raw `systems.supports` value (empty when absent or valid). */
export function supportsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.supports');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}
