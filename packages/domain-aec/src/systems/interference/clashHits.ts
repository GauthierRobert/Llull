/**
 * Maps the clash machinery of `industrial/clash` onto interference hits: physical = solid bodies (hard clashes), insulation = insulation envelopes,
 * maintenance = equipment clearance zones, bundle-pull zones and valve operator envelopes; operational = none here (part envelopes and operation spaces come from `aspectHits` / `spaceHits`).
 * Hits are reported per OWNING object (equipment, member, tray, pipe run, ...), never per mesh part.
 */

import type { CadDocument } from '@core/model/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { fromMm } from '@core/model/units';
import { type Clash, findClashes } from '../../industrial/clash/clash';
import { findLocalClashes } from '../../industrial/clash/clashLocal';
import { externalBodies } from '../../industrial/clash/clashSources';
import type { Aspect } from './model';
import { type InterferenceHit, sortAspects } from './severity';

/** Default penetration ignored by the interference test, in mm (as `check_clashes`). */
export const DEFAULT_TOLERANCE_MM = 5;

/** The owning object of a clash body id: `run-4/pipe-2` and `run-4/valve-1/wheel` belong to run `run-4`; element ids are their own owner. */
export const ownerOf = (bodyId: string): string => {
  const slash = bodyId.indexOf('/');
  return slash < 0 ? bodyId : bodyId.slice(0, slash);
};

const sortedPair = (a: string, b: string): readonly [string, string] => (a <= b ? [a, b] : [b, a]);

/** Aspects of a clash: the maintenance aspect for zones and operator envelopes, insulation for envelopes, physical otherwise. */
function aspectsOf(clash: Clash, accessories: ReadonlySet<string>): readonly [Aspect, Aspect] {
  if (clash.kind === 'clearance') return sortAspects('maintenance', 'physical');
  if (clash.kind === 'insulation') return sortAspects('insulation', 'physical');
  return accessories.has(clash.a) || accessories.has(clash.b)
    ? sortAspects('maintenance', 'physical')
    : sortAspects('physical', 'physical');
}

/** Overlap hits of `clashes` (owner pairs; two parts of one object never interfere). */
export function overlapHits(doc: CadDocument, clashes: readonly Clash[]): InterferenceHit[] {
  const accessories = new Set(
    externalBodies(doc)
      .filter((body) => body.accessoryOf !== undefined)
      .map((body) => body.id),
  );
  return clashes.flatMap((clash) => {
    const pair = sortedPair(ownerOf(clash.a), ownerOf(clash.b));
    return pair[0] === pair[1] ? [] : [{ pair, aspects: aspectsOf(clash, accessories), kind: 'overlap' as const }];
  });
}

/** Overlap hits of the whole model. */
export function allOverlapHits(doc: CadDocument, toleranceMm: number, spatialIndex?: SpatialIndexPort | null): InterferenceHit[] {
  return overlapHits(doc, findClashes(doc, null, fromMm(doc, toleranceMm), undefined, spatialIndex));
}

/** Overlap hits of the elements `changed` against their neighbours (local detect). */
export function localOverlapHits(doc: CadDocument, changed: ReadonlySet<string>, toleranceMm: number): InterferenceHit[] {
  return overlapHits(doc, findLocalClashes(doc, changed, fromMm(doc, toleranceMm)));
}
