/** `fireproofing_takeoff` (FR-S3P-17): area, volume and mass of the fireproofing records, per host and in total. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuseFireproofing } from './codes';
import { measureFireproofing, type FireproofingMeasure } from './measure';
import { FIREPROOFING_CONDITIONS, fireproofingRecords, getFireproofing } from './model';

const total = (measures: readonly FireproofingMeasure[]): Record<string, number> => ({
  records: measures.length,
  fireproofedLengthMm: measures.reduce((sum, measure) => sum + measure.fireproofedLengthMm, 0),
  surfaceAreaM2: measures.reduce((sum, measure) => sum + measure.surfaceAreaMm2, 0) / 1e6,
  volumeM3: measures.reduce((sum, measure) => sum + measure.volumeM3, 0),
  massKg: measures.reduce((sum, measure) => sum + measure.massKg, 0),
});

/**
 * @affects none; data = { members: FireproofingMeasure[], totals: { all, add, retain }, orphans: string[] }
 * @invariant members follow record order; areaMm2 is the protection CROSS-SECTION, volume = area x fireproofed length, mass = volume x density; records whose host is gone are listed in orphans, not measured
 * @failure non-mm document -> FPR_UNITS_UNSUPPORTED; unknown record id / host id in the filter -> FPR_RECORD_UNKNOWN
 */
export const fireproofingTakeoff = defineCommand({
  name: 'fireproofing_takeoff',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Read-only quantities of the fireproofing (add_fireproofing): per protected host data.members[] { id, hostId, hostKind member|skirt|legs, mark, type, thicknessMm, rating, condition, zoneTopMm, lengthMm, fireproofedLengthMm, areaMm2 (protection cross-section), surfaceAreaMm2, volumeM3, massKg, densityKgM3 }, ' +
    'and data.totals { all, add, retain } with records, fireproofedLengthMm, surfaceAreaM2, volumeM3, massKg. Quantities are derived from the host now, so they follow a moved / resized member. Optional ids / hostIds / condition filters. Mm documents only.',
  params: z.object({
    ids: z.array(z.string()).describe('Only these fireproofing record ids.').optional(),
    hostIds: z.array(z.string()).describe('Only the records on these host ids (members, vessels).').optional(),
    condition: z.enum(FIREPROOFING_CONDITIONS).describe('Only "add" or only "retain" protection.').optional(),
  }),
  run: (doc, params): CommandResult => {
    if (doc.units !== 'mm')
      return refuseFireproofing(doc, 'fireproofing_takeoff', 'FPR_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const records = fireproofingRecords(getFireproofing(doc));
    const unknown = [
      ...(params.ids ?? []).filter((id) => !records.some((record) => record.id === id)),
      ...(params.hostIds ?? []).filter((id) => !records.some((record) => record.hostId === id)),
    ];
    if (unknown.length > 0)
      return refuseFireproofing(
        doc,
        'fireproofing_takeoff',
        'FPR_RECORD_UNKNOWN',
        `no fireproofing record / host ${unknown.join(', ')}`,
        unknown,
      );
    const wanted = records.filter(
      (record) =>
        (params.ids === undefined || params.ids.includes(record.id)) &&
        (params.hostIds === undefined || params.hostIds.includes(record.hostId)) &&
        (params.condition === undefined || record.condition === params.condition),
    );
    const members: FireproofingMeasure[] = [];
    const orphans: string[] = [];
    for (const record of wanted) {
      const measured = measureFireproofing(doc, record);
      if (measured.ok) members.push(measured.measure);
      else orphans.push(record.id);
    }
    const totals = {
      all: total(members),
      add: total(members.filter((measure) => measure.condition === 'add')),
      retain: total(members.filter((measure) => measure.condition === 'retain')),
    };
    return report(
      doc,
      members.length === 0
        ? `Fireproofing takeoff: no records${orphans.length > 0 ? `; ${orphans.length} orphan(s)` : ''}.`
        : `Fireproofing takeoff: ${members.length} host(s), ${(totals.all.volumeM3 as number).toFixed(4)} m3, ${(totals.all.massKg as number).toFixed(1)} kg, ${(totals.all.surfaceAreaM2 as number).toFixed(2)} m2 surface${orphans.length > 0 ? `; orphan record(s): ${orphans.join(', ')}` : ''}.`,
      { members, totals, orphans },
    );
  },
});
