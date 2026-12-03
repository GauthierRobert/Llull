/** Relationships of spaces and penetrations: a space sits in its parent space and follows its host; a provision depends on the service and the host it crosses; contents of a space on request. */

import type { CadDocument } from '@core/model/types';
import { getPenetrations, provisionsOf } from '../../penetrations/model';
import { getSpaces, spacesOf } from '../../spaces/model';
import { objectIsMember, spaceObjects } from '../../spaces/objects';
import { volumeOf } from '../../spaces/volume';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

function nodes(doc: CadDocument): RelationNode[] {
  return [
    ...spacesOf(getSpaces(doc)).map((space) => ({ id: space.id, kind: 'space', tag: space.name })),
    ...provisionsOf(getPenetrations(doc)).map((provision) => ({ id: provision.id, kind: 'provision' })),
  ];
}

function edges(doc: CadDocument): RelationEdge[] {
  const out: RelationEdge[] = [];
  for (const space of spacesOf(getSpaces(doc))) {
    if (space.parentId !== undefined) out.push({ child: space.id, parent: space.parentId, relation: 'insideSpace' });
    if (space.attachedTo !== undefined) out.push({ child: space.id, parent: space.attachedTo.objectId, relation: 'attachedTo' });
  }
  for (const provision of provisionsOf(getPenetrations(doc))) {
    out.push({ child: provision.id, parent: provision.sourceId, relation: 'penetrates' });
    out.push({ child: provision.id, parent: provision.hostId, relation: 'inHost' });
  }
  return out;
}

/** The objects whose centroid lies in space `id`: `containedIn` edges to it. */
function dynamic(doc: CadDocument, id: string): { nodes: RelationNode[]; edges: RelationEdge[] } {
  const space = spacesOf(getSpaces(doc)).find((candidate) => candidate.id === id);
  const volume = space === undefined || doc.units !== 'mm' ? null : volumeOf(doc, space);
  if (space === undefined || volume === null) return { nodes: [], edges: [] };
  const members = spaceObjects(doc).filter((object) => objectIsMember(volume, object, 'centroid'));
  return {
    nodes: members.map((object) => ({ id: object.id, kind: object.kind, tag: object.tag })),
    edges: members.map((object) => ({ child: object.id, parent: id, relation: 'containedIn' })),
  };
}

export const spacesRelationships: RelationshipProvider = { name: 'spaces', nodes, edges, dynamic };
