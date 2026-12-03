/** Takeoff lines of trenches for `quantity_takeoff` (FR-S3P-45): `trench.<section type>.m` plan length and `.m3` excavation, `trench.concrete.m3` and `trench.backfill.m3` (the closed forms of `trench_quantities`). */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { civilObjectsOf, getCivil } from '../model';

interface Row {
  readonly id: string;
  readonly lengthM: number;
  readonly excavationM3: number;
  readonly concreteM3: number;
  readonly backfillM3: number;
}

/** Adds the trench lines of `doc`. */
export function addTrenchTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  const trenches = civilObjectsOf(getCivil(doc), 'trench');
  if (trenches.length === 0) return;
  const rows = (execute(doc, 'trench_quantities', {}).data as { trenches?: Row[] } | undefined)?.trenches ?? [];
  for (const trench of trenches) {
    const row = rows.find((candidate) => candidate.id === trench.id);
    if (row === undefined) continue;
    const label = `Trenches, ${trench.section.type}`;
    takeoff.add(
      'excavation',
      trench.section.type,
      label,
      [
        ['m', 'plan length', row.lengthM],
        ['m3', 'excavation', row.excavationM3],
      ],
      'trench',
    );
    if (row.concreteM3 > 0)
      takeoff.add('excavation', 'concrete', 'Trench concrete bed and surround', [['m3', 'concrete', row.concreteM3]], 'trench');
    if (row.backfillM3 > 0) takeoff.add('excavation', 'backfill', 'Trench backfill', [['m3', 'backfill', row.backfillM3]], 'trench');
  }
}
