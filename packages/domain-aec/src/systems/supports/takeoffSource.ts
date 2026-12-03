/** Takeoff lines of the placed supports for `quantity_takeoff` (FR-S3P-45): `supportAssembly.<assembly id | byRule>.ea` per placed support and `supportAssembly.trapeze.ea` per trapeze (the parts and loads are in `support_bom`). */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { getSupports } from './model';

/** Adds the support lines of `doc`. */
export function addSupportTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  const supports = getSupports(doc);
  for (const id of supports.supportOrder) {
    const support = supports.supports[id];
    if (support === undefined) continue;
    const assembly = support.byRule ? 'byRule' : (support.assemblyId ?? 'byRule');
    takeoff.add('pipeSupport', assembly, `Pipe supports, ${assembly}`, [['ea', 'count', 1]], 'supportAssembly');
  }
  for (const id of supports.designedOrder) {
    const frame = supports.designed[id]?.frame;
    if (frame !== undefined)
      takeoff.add('pipeSupport', `designed-${frame}`, `Pipe supports, designed ${frame}`, [['ea', 'count', 1]], 'supportAssembly');
  }
  if (supports.trapezeOrder.length > 0)
    takeoff.add('pipeSupport', 'trapeze', 'Pipe supports, trapeze', [['ea', 'count', supports.trapezeOrder.length]], 'supportAssembly');
}
