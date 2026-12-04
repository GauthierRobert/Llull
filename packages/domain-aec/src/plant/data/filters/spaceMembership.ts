/** Which spaces each model object lies in (centroid rule), keyed by the model object id: the values of the `space` filter field (name and id of every space). */

import type { CadDocument } from '@core/model/types';
import { getSpaces } from '../../../systems/spaces/model';
import { objectIsMember, spaceObjects } from '../../../systems/spaces/objects';
import { volumeOf } from '../../../systems/spaces/volume';

export function spaceMembership(doc: CadDocument): ReadonlyMap<string, readonly string[]> {
  const slice = getSpaces(doc);
  const objects = spaceObjects(doc);
  const members = new Map<string, string[]>();
  for (const id of slice.spaceOrder) {
    const space = slice.spaces[id];
    const volume = space === undefined ? null : volumeOf(doc, space);
    if (space === undefined || volume === null) continue;
    for (const object of objects)
      if (objectIsMember(volume, object, 'centroid')) members.set(object.id, [...(members.get(object.id) ?? []), space.name, space.id]);
  }
  return members;
}
