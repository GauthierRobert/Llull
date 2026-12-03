/** Load validation of `doc.systems.construction`: schema first, then the references (parent -> package, kind rule, no cycle). Bounds are those of the commands (model.ts). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { own } from '../shared/own';
import { MAX_ID_LENGTH, MAX_MEMBERS, PACKAGE_KINDS, PARENT_KIND, RESERVED_IDS, scheduleProblem } from './model';

const idSchema = z
  .string()
  .min(1)
  .max(MAX_ID_LENGTH)
  .refine((id) => !RESERVED_IDS.has(id), 'reserved key');
const idList = z.array(idSchema).max(MAX_MEMBERS);

const packageSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(PACKAGE_KINDS),
  name: z.string().min(1).max(MAX_ID_LENGTH).optional(),
  parentId: idSchema.optional(),
  members: z.strictObject({ spaceIds: idList.optional(), systems: idList.optional(), objectIds: idList.optional() }),
  plannedStart: z.string().optional(),
  plannedEnd: z.string().optional(),
});

const sliceSchema = z.strictObject({
  version: z.literal(1),
  packages: z.record(idSchema, packageSchema),
  order: z.array(idSchema).max(MAX_MEMBERS),
  installed: idList.optional(),
});

type Slice = z.infer<typeof sliceSchema>;

/** Whether walking the parents of `id` comes back to it (or loops). */
function inCycle(slice: Slice, id: string): boolean {
  const seen = new Set<string>([id]);
  let current = own(slice.packages, id)?.parentId;
  while (current !== undefined) {
    if (seen.has(current)) return true;
    seen.add(current);
    current = own(slice.packages, current)?.parentId;
  }
  return false;
}

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.construction';
  const errors = orderErrors(root, 'package', slice.packages, slice.order);
  const installed = slice.installed ?? [];
  if (new Set(installed).size !== installed.length) errors.push(`${root}.installed: an object is listed twice`);
  for (const pkg of Object.values(slice.packages)) {
    const path = `${root}.packages.${pkg.id}`;
    const schedule = scheduleProblem(pkg.plannedStart, pkg.plannedEnd);
    if (schedule !== null) errors.push(`${path}: ${schedule}`);
    const parent = pkg.parentId === undefined ? undefined : own(slice.packages, pkg.parentId);
    const wanted = PARENT_KIND[pkg.kind];
    if (pkg.parentId !== undefined && parent === undefined) errors.push(`${path}.parentId: package ${pkg.parentId} does not exist`);
    else if (inCycle(slice, pkg.id)) errors.push(`${path}.parentId: the package is its own ancestor`);
    else if (parent !== undefined && parent.kind !== wanted)
      errors.push(`${path}.parentId: a ${pkg.kind} hangs under a ${wanted ?? 'root'}, not a ${parent.kind}`);
  }
  return errors;
}

/** Errors of the raw `systems.construction` value (empty when absent or valid). */
export function constructionErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.construction');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}
