/** Schema of `doc.systems.placement` for load-time validation (shape and order list; a reference that is gone is kept: the constraint then does nothing and is released at the next change). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';

const finite = z.number().finite();

const referenceSchema = z.union([
  z.object({ kind: z.literal('grid'), grid: z.string(), angleDeg: finite.optional(), angleLabel: z.string().optional(), radiusMm: finite }),
  z.object({ kind: z.literal('member'), memberId: z.string(), at: z.enum(['start', 'end', 'middle']) }),
  z.object({ kind: z.literal('equipment'), equipmentId: z.string() }),
  z.object({ kind: z.literal('port'), equipmentId: z.string(), mark: z.string().min(1) }),
]);

const sliceSchema = z.object({
  version: z.literal(1),
  constraints: z.record(
    z.string(),
    z.object({ id: z.string(), reference: referenceSchema, offsetMm: z.tuple([finite, finite]), alongPortMm: finite }),
  ),
  constraintOrder: z.array(z.string()),
});

/** The constraint ids whose equipment / port reference chain returns to its own key (a self-reference or a longer cycle). */
function cycleErrors(constraints: Readonly<Record<string, { reference: { kind: string; equipmentId?: string } }>>): string[] {
  const errors: string[] = [];
  for (const id of Object.keys(constraints)) {
    const seen = new Set<string>();
    let current: string | undefined = id;
    while (current !== undefined) {
      const reference: { kind: string; equipmentId?: string } | undefined = Object.hasOwn(constraints, current)
        ? constraints[current]?.reference
        : undefined;
      const next: string | undefined = reference?.kind === 'equipment' || reference?.kind === 'port' ? reference.equipmentId : undefined;
      if (next === id) {
        errors.push(`systems.placement.constraints.${id}.reference: the reference chain returns to ${id} (a cycle)`);
        break;
      }
      if (next === undefined || seen.has(next)) break;
      seen.add(next);
      current = next;
    }
  }
  return errors;
}

/** Errors of the raw `systems.placement` value (empty when absent or valid). */
export function placementErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.placement');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  return [...orderErrors('systems.placement', 'constraint', slice.constraints, slice.constraintOrder), ...cycleErrors(slice.constraints)];
}
