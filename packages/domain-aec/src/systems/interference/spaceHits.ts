/**
 * Hits of attached spaces (FR-S3P-23): a maintenance space attached to an object is the `maintenance` aspect, an operation space the `operational` aspect; another object's
 * body inside it is a hit against that object's physical aspect.
 * @invariant only attached spaces count (they belong to an object); the host never hits its own space; empty without attached maintenance / operation spaces; with `focus`, only pairs with an owner (or the host) in it
 */

import type { CadDocument } from '@core/model/types';
import { objectIsMember, spaceObjects } from '../spaces/objects';
import { getSpaces, spacesOf } from '../spaces/model';
import { volumeOf } from '../spaces/volume';
import { type InterferenceHit, sortAspects } from './severity';

export function spaceHits(doc: CadDocument, toleranceMm: number, focus?: ReadonlySet<string>): InterferenceHit[] {
  if (doc.units !== 'mm') return [];
  const spaces = spacesOf(getSpaces(doc)).filter(
    (space) => space.attachedTo !== undefined && (space.kind === 'maintenance' || space.kind === 'operation'),
  );
  if (spaces.length === 0) return [];
  const objects = spaceObjects(doc);
  const hits: InterferenceHit[] = [];
  for (const space of spaces) {
    const host = space.attachedTo?.objectId as string;
    const volume = volumeOf(doc, space);
    if (volume === null) continue;
    const aspect = space.kind === 'maintenance' ? 'maintenance' : 'operational';
    for (const object of objects) {
      if (object.id === host || !objectIsMember(volume, object, 'overlap', toleranceMm)) continue;
      if (focus !== undefined && !focus.has(object.id) && !focus.has(host)) continue;
      hits.push({
        pair: object.id < host ? [object.id, host] : [host, object.id],
        aspects: sortAspects(aspect, 'physical'),
        kind: 'overlap',
      });
    }
  }
  return hits;
}
