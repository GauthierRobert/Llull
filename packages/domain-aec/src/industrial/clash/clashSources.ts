/**
 * Extension point of `check_clashes` for solids that are not building elements (02 RTE M3: spec-driven pipe runs and their insulation envelopes).
 * A plugin registers a pure source when it is installed (`CadPlugin.onInstall`); `check_clashes` asks every source for its bodies. The clash code stays unaware of the domain.
 * @invariant a source is pure and returns bodies in document units; with no source registered, `check_clashes` behaves as before
 */

import type { CadDocument } from '@core/model/types';
import type { OrientedBox } from './clashBoxes';

export interface ExternalBody {
  /** Id reported in `Clash.a` / `Clash.b` (a pipe part id such as `run-4/pipe-2`). */
  readonly id: string;
  /**
   * `solid`: the body itself, a hit is a hard clash. `envelope`: insulation around it, a hit is an `insulation` clash (unless the solid already clashes).
   * `clearance`: a keep-clear zone (a maintenance space such as a tube-bundle pull), a hit by any other body is a `clearance` clash.
   */
  readonly kind: 'solid' | 'envelope' | 'clearance';
  readonly box: OrientedBox;
  /** Bodies of one group (a run) never clash with each other. */
  readonly group: string;
  /** Groups, building element ids and body ids this body is connected to by design (an attached run, the equipment its nozzle sits on, the one body of another run that it touches at a junction): no clash with them. */
  readonly connectedTo: readonly string[];
  /** Accessory bodies (a valve operator envelope): the id of the part they belong to, so a report can name it. */
  readonly accessoryOf?: string;
}

export type ClashSource = (doc: CadDocument) => readonly ExternalBody[];

const sources = new Set<ClashSource>();

/** Registers `source` (idempotent: the same function is kept once). */
export function registerClashSource(source: ClashSource): void {
  sources.add(source);
}

/** The bodies of every registered source for `doc`. */
export function externalBodies(doc: CadDocument): ExternalBody[] {
  return [...sources].flatMap((source) => [...source(doc)]);
}

/** Pairs `<service group>|<building element id>` that must not be reported as clashes (a crossing that is opened or provided: penetrations plugin). */
export type ClashExemptions = (doc: CadDocument) => ReadonlySet<string>;

const exemptions = new Set<ClashExemptions>();

/** Registers `exemptions` (idempotent). */
export function registerClashExemptions(source: ClashExemptions): void {
  exemptions.add(source);
}

/** Whether a clash between `a` and `b` (element ids or body ids such as `run-4/pipe-2`) is exempt: either side's service group paired with the other side's element. */
export function clashExemptor(doc: CadDocument): (a: string, b: string) => boolean {
  const pairs = new Set([...exemptions].flatMap((source) => [...source(doc)]));
  if (pairs.size === 0) return () => false;
  const group = (id: string): string => id.split('/')[0] as string;
  return (a, b) => pairs.has(`${group(a)}|${b}`) || pairs.has(`${group(b)}|${a}`);
}
