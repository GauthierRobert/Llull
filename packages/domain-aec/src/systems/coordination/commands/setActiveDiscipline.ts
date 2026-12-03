import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCoordination } from '../codes';
import { DISCIPLINES, getCoordination, ownershipOf, withCoordination, type Discipline, type OwnershipRecord } from '../model';

const NAME = 'set_active_discipline';

/**
 * @affects doc.systems.coordination.ownership.active and .forceReason
 * @invariant forceReason is stored with the active discipline and is dropped by every later call that does not repeat it; "none" clears both
 * @failure a blank forceReason, or a forceReason with discipline none -> S3P_DISCIPLINE_INVALID
 */
export const setActiveDiscipline = defineCommand({
  name: NAME,
  description:
    'Set the discipline this document is worked as: piping, hvac, electrical, structure or equipment ("none" turns the check off). While one is active, a command whose result changes or removes ' +
    'an object owned (set_discipline_owner) by ANOTHER discipline is refused with S3P_DISCIPLINE_OWNED and the document unchanged; objects of the active discipline and objects nobody owns are free. ' +
    'forceReason (non-empty) allows those cross-discipline edits on purpose and records why; it holds until the next set_active_discipline call (which drops it unless repeated). ' +
    'Returns data = { active, forced, forceReason }; affected = [] (no object changes).',
  params: z.object({
    discipline: z
      .enum([...DISCIPLINES, 'none'])
      .describe('The discipline commands run as: piping, hvac, electrical, structure, equipment; "none" clears the active discipline.'),
    forceReason: z
      .string()
      .max(512)
      .optional()
      .describe(
        'Non-empty reason to allow edits of objects owned by another discipline while this discipline is active (the override is recorded).',
      ),
  }),
  run: (doc, params): CommandResult => {
    const reason = params.forceReason?.trim();
    if (params.forceReason !== undefined && (reason === '' || params.discipline === 'none'))
      return refuseCoordination(
        doc,
        NAME,
        'S3P_DISCIPLINE_INVALID',
        reason === '' ? 'forceReason is blank' : 'forceReason needs an active discipline',
        [],
        ['forceReason'],
      );
    const slice = getCoordination(doc);
    const record = ownershipOf(slice);
    const active: Discipline | undefined = params.discipline === 'none' ? undefined : params.discipline;
    const next: OwnershipRecord = {
      owners: record.owners,
      ...(active === undefined ? {} : { active }),
      ...(active === undefined || reason === undefined ? {} : { forceReason: reason }),
    };
    const same = next.active === record.active && next.forceReason === record.forceReason;
    return {
      document: same ? doc : withCoordination(doc, { ...slice, ownership: next }),
      summary: `${NAME}: ${active === undefined ? 'no active discipline' : `active discipline ${active}${next.forceReason === undefined ? '' : ` (cross-discipline edits forced: ${next.forceReason})`}`}${same ? ' (unchanged)' : ''}.`,
      affected: [],
      data: { active: active ?? null, forced: next.forceReason !== undefined, forceReason: next.forceReason ?? null },
    };
  },
});
