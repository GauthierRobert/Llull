/** Fireproofing mass joined to the member self-weight (TR-S3P-07): kg per metre of member axis, spread over the whole member (a zoned column weighs its protection once). */

import type { CadDocument } from '@core/model/types';
import { measureFireproofing } from './measure';
import { fireproofingRecords, getFireproofing } from './model';

/** Member id -> protection mass per metre of member axis (kg/m); empty without fireproofing or in a non-mm document. */
export function fireproofingKgPerMetre(doc: CadDocument): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  if (doc.units !== 'mm') return out;
  for (const record of fireproofingRecords(getFireproofing(doc))) {
    const measured = measureFireproofing(doc, record);
    if (!measured.ok || measured.measure.hostKind !== 'member' || !(measured.measure.lengthMm > 0)) continue;
    out.set(record.hostId, (out.get(record.hostId) ?? 0) + (measured.measure.massKg * 1000) / measured.measure.lengthMm);
  }
  return out;
}
