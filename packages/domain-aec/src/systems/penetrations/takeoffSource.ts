/** Takeoff lines of provisions for `quantity_takeoff` (FR-S3P-45): `provision.<type>.ea` per non-rejected provision (a rejected one is not built) and `provision.firestop.ea` per assigned firestop. */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { getPenetrations, provisionsOf } from './model';

/** Adds the provision lines of `doc`. */
export function addProvisionTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  for (const provision of provisionsOf(getPenetrations(doc))) {
    if (provision.status === 'rejected') continue;
    takeoff.add('connection', provision.type, `Provisions, ${provision.type}`, [['ea', 'count', 1]], 'provision');
    if (provision.firestop !== undefined)
      takeoff.add('connection', 'firestop', 'Provisions, firestop seals', [['ea', 'count', 1]], 'provision');
  }
}
