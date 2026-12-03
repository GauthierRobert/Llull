/**
 * Extension point of `quantity_takeoff` for objects that are not building elements (FR-S3P-45): a plugin registers a pure source from `CadPlugin.onInstall` and
 * `computeTakeoff` asks every source for its lines (duct runs, raceway, supports, provisions, trenches, taps, markers ...).
 * @invariant a source is pure and only adds lines to the accumulator; with no source registered `quantity_takeoff` is unchanged
 */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from './takeoffBasics';

export type TakeoffSource = (doc: CadDocument, takeoff: TakeoffAccumulator) => void;

const sources = new Set<TakeoffSource>();

/** Registers `source` (idempotent: the same function is kept once). */
export function registerTakeoffSource(source: TakeoffSource): void {
  sources.add(source);
}

/** Lets every registered source add its lines for `doc`. */
export function addRegisteredTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  for (const source of sources) source(doc, takeoff);
}
