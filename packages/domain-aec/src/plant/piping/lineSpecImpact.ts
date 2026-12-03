/**
 * The change a spec revision makes to the parts of a run (the impact preview of Synchronize Model with Catalog, S3P-MDL-05 / S3P-REF-03): the parts of the
 * run derived before and after, paired by part id; a part changes when its catalogue row, type, size, rating, outside diameter or wall differ.
 * @invariant pure; part ids depend on route order only, so a part that exists in both derivations is the same part
 */

import type { RoutedPart } from '@aec/plant/types';

export interface PartFacts {
  readonly catalogueKey: string;
  readonly typeKey: string;
  readonly dn: number;
  readonly dn2: number | null;
  readonly rating: string | null;
  readonly outsideDiameterMm: number | null;
  readonly wallMm: number | null;
}

export interface PartChange {
  readonly partId: string;
  readonly kind: RoutedPart['kind'];
  /** What differs: `size`, `type`, `rating`, `row`, `outsideDiameter`, `wall`. */
  readonly changes: readonly string[];
  readonly before: PartFacts | null;
  readonly after: PartFacts | null;
}

const factsOf = (part: RoutedPart): PartFacts => ({
  catalogueKey: part.catalogueKey,
  typeKey: part.typeKey,
  dn: part.dn,
  dn2: part.dn2 ?? null,
  rating: part.ports.find((port) => port.rating !== undefined)?.rating ?? null,
  outsideDiameterMm: part.dims['outsideDiameter'] ?? null,
  wallMm: part.dims['wall'] ?? null,
});

function differences(before: PartFacts, after: PartFacts): string[] {
  const found: string[] = [];
  if (before.dn !== after.dn || before.dn2 !== after.dn2) found.push('size');
  if (before.typeKey !== after.typeKey) found.push('type');
  if (before.rating !== after.rating) found.push('rating');
  if (before.outsideDiameterMm !== after.outsideDiameterMm) found.push('outsideDiameter');
  if (before.wallMm !== after.wallMm) found.push('wall');
  if (found.length === 0 && before.catalogueKey !== after.catalogueKey) found.push('row');
  return found;
}

/** The parts that change, appear or disappear between two derivations of one run (route order of the later derivation first, then the removed ones). */
export function partChanges(before: readonly RoutedPart[], after: readonly RoutedPart[]): PartChange[] {
  const was = new Map(before.map((part) => [part.id, part]));
  const result: PartChange[] = [];
  for (const part of after) {
    const old = was.get(part.id);
    was.delete(part.id);
    if (old === undefined) {
      result.push({ partId: part.id, kind: part.kind, changes: ['added'], before: null, after: factsOf(part) });
      continue;
    }
    const changes = differences(factsOf(old), factsOf(part));
    if (changes.length > 0) result.push({ partId: part.id, kind: part.kind, changes, before: factsOf(old), after: factsOf(part) });
  }
  for (const old of was.values()) result.push({ partId: old.id, kind: old.kind, changes: ['removed'], before: factsOf(old), after: null });
  return result;
}
