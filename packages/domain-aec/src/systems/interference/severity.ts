/**
 * Severity of a hit from the aspect settings (§5.4): required x required = severe, a required body inside the clearance distance of another =
 * clearance, any optional aspect = optional, any off aspect = not reported; one hit per object pair at the highest severity.
 */

import { ASPECTS, SEVERITIES, type Aspect, type AspectSetting, type InterferenceSeverity } from './model';

/** A geometric hit between two owning objects, before the settings rank it. */
export interface InterferenceHit {
  /** Owning object ids, sorted. */
  readonly pair: readonly [string, string];
  /** Aspects of the two bodies, in `ASPECTS` order. */
  readonly aspects: readonly [Aspect, Aspect];
  /** `overlap`: the bodies intersect; `distance`: two physical bodies closer than the clearance distance of their class pair. */
  readonly kind: 'overlap' | 'distance';
  /** Gap in mm of a `distance` hit. */
  readonly gapMm?: number;
}

export interface RankedHit extends InterferenceHit {
  readonly key: string;
  readonly severity: InterferenceSeverity;
}

const severityRank = (severity: InterferenceSeverity): number => SEVERITIES.indexOf(severity);
const aspectRank = (aspects: readonly [Aspect, Aspect]): number =>
  ASPECTS.indexOf(aspects[0]) * ASPECTS.length + ASPECTS.indexOf(aspects[1]);

/** Aspects in `ASPECTS` order. */
export const sortAspects = (a: Aspect, b: Aspect): readonly [Aspect, Aspect] =>
  ASPECTS.indexOf(a) <= ASPECTS.indexOf(b) ? [a, b] : [b, a];

/** Record key of a pair and its aspects. */
export const recordKey = (pair: readonly [string, string], aspects: readonly [Aspect, Aspect]): string =>
  `${pair[0]}|${pair[1]}|${aspects[0]}/${aspects[1]}`;

/** The severity `hit` has under `settings`, or null when an aspect is off. */
export function severityOf(hit: InterferenceHit, settings: Readonly<Record<Aspect, AspectSetting>>): InterferenceSeverity | null {
  const [first, second] = [settings[hit.aspects[0]], settings[hit.aspects[1]]];
  if (first === 'off' || second === 'off') return null;
  if (first === 'optional' || second === 'optional') return 'optional';
  return hit.kind === 'distance' ? 'clearance' : 'severe';
}

/**
 * Ranked hits, one per object pair at its highest severity (ties: the lower aspect pair), ordered severity, then key.
 * @invariant deterministic: independent of the order of `hits`
 */
export function rankHits(hits: readonly InterferenceHit[], settings: Readonly<Record<Aspect, AspectSetting>>): RankedHit[] {
  const best = new Map<string, RankedHit>();
  for (const hit of hits) {
    const severity = severityOf(hit, settings);
    if (severity === null || hit.pair[0] === hit.pair[1]) continue;
    const candidate: RankedHit = { ...hit, key: recordKey(hit.pair, hit.aspects), severity };
    const pairKey = `${hit.pair[0]}|${hit.pair[1]}`;
    const current = best.get(pairKey);
    const better =
      current === undefined ||
      severityRank(severity) < severityRank(current.severity) ||
      (severity === current.severity && aspectRank(hit.aspects) < aspectRank(current.aspects));
    if (better) best.set(pairKey, candidate);
  }
  return [...best.values()].sort(
    (x, y) => severityRank(x.severity) - severityRank(y.severity) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0),
  );
}
