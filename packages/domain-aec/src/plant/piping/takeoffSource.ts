/**
 * Takeoff lines of the S3P-M11 piping objects for `quantity_takeoff` (FR-S3P-45): `pipeTap.<purpose>.ea` per tap, `pipeMitre.cuts.ea` per mitred bend and `pipeMitre.welds.ea` per mitre cut
 * (the counts of `piping_takeoff`, so both reports agree).
 */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { getPiping } from './model';

/** Adds the tap and mitre lines of `doc`. */
export function addPipingConstructionTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  const piping = getPiping(doc);
  for (const id of piping.tieInOrder) {
    const tap = piping.tieIns[id]?.tap;
    if (tap !== undefined) takeoff.add('pipe', tap.purpose, `Pipe taps, ${tap.purpose}`, [['ea', 'count', 1]], 'pipeTap');
  }
  if (!piping.runOrder.some((id) => piping.runs[id]?.mitre !== undefined)) return;
  const counts = (execute(doc, 'piping_takeoff', {}).data as { counts?: Record<string, number> } | undefined)?.counts ?? {};
  const bends = counts['pipeMitre'] ?? 0;
  const welds = counts['mitreWelds'] ?? 0;
  if (bends > 0) takeoff.add('pipe', 'cuts', 'Mitred bends', [['ea', 'count', bends]], 'pipeMitre');
  if (welds > 0) takeoff.add('pipe', 'welds', 'Mitre cut welds', [['ea', 'count', welds]], 'pipeMitre');
}
