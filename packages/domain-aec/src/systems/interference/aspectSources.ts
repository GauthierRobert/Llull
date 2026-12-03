/**
 * Extension point of the interference check for the maintenance and operational aspects of an object's parts (FR-S3P-32 / FR-SVC-21, S3P-REF-06): a plugin registers a pure source from
 * `CadPlugin.onInstall` and `run_interference_check` asks every source for its envelopes. An envelope is a box that must stay free of other objects' solid bodies (a valve stem withdrawal,
 * a flange bolt-removal space, the operator access of a valve). Unlike a `clearance` clash body it is NOT seen by `check_clashes`: it only exists for the interference aspects.
 * @invariant a source is pure and returns envelopes in mm; with no source registered the interference check is unchanged
 */

import type { CadDocument } from '@core/model/types';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';

export interface AspectBody {
  /** Id of the envelope, `<part id>/<rule>` (named in the record's message). */
  readonly id: string;
  /** Owning object id of the part (a pipe run): the interference record names it. */
  readonly ownerId: string;
  readonly aspect: 'maintenance' | 'operational' | 'insulation';
  readonly box: OrientedBox;
  /** Object ids, groups and element ids the envelope is connected to by design (the owner's own run, the equipment its nozzles sit on, its supports): never a hit. */
  readonly connectedTo: readonly string[];
}

export type AspectSource = (doc: CadDocument) => readonly AspectBody[];

const sources = new Set<AspectSource>();

/** Registers `source` (idempotent: the same function is kept once). */
export function registerAspectSource(source: AspectSource): void {
  sources.add(source);
}

/** The envelopes of every registered source for `doc`. */
export function aspectBodies(doc: CadDocument): AspectBody[] {
  return [...sources].flatMap((source) => [...source(doc)]);
}
