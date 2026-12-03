/** The `space` tab: spaces by their parent (kind = the space kind); with `includeObjects` the objects whose centroid is inside a space are its leaves. */

import type { CadDocument } from '@core/model/types';
import { getSpaces, spacesOf, type Space } from '../../spaces/model';
import { objectIsMember, spaceObjects } from '../../spaces/objects';
import { volumeOf } from '../../spaces/volume';
import { nodesOf, type Budget, type WorkspaceNode } from './tree';

export function spaceTab(doc: CadDocument, budget: Budget, includeObjects: boolean): WorkspaceNode[] {
  const spaces = spacesOf(getSpaces(doc));
  const ids = new Set(spaces.map((space) => space.id));
  const objects = includeObjects ? spaceObjects(doc) : [];
  const node = (space: Space, seen: ReadonlySet<string>): WorkspaceNode | null => {
    if (seen.has(space.id)) return null;
    const below = nodesOf(
      spaces.filter((candidate) => candidate.parentId === space.id),
      (child) => node(child, new Set([...seen, space.id])),
    );
    const volume = includeObjects ? volumeOf(doc, space) : null;
    const members =
      volume === null
        ? []
        : nodesOf(
            objects.filter((object) => objectIsMember(volume, object, 'centroid')),
            (object) => budget.node(object.id, object.kind, object.tag),
          );
    return budget.node(space.id, space.kind, space.name, [...below, ...members]);
  };
  return nodesOf(
    spaces.filter((space) => space.parentId === undefined || !ids.has(space.parentId)),
    (space) => node(space, new Set()),
  );
}
