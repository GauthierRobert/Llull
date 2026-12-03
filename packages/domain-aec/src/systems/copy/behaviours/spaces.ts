/** Copy behaviour of spaces: an attached space follows its copied host (offset flipped with a mirrored host); a free or detached space is copied as a volume (a box when the transform keeps the axes, else a prism). */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { getSpaces, spacesOf, withSpaces, type Space, type SpaceShape } from '../../spaces/model';
import { volumeOf, type Volume } from '../../spaces/volume';
import { own } from '../../shared/own';
import { bumpTag, chooseTag } from '../naming';
import { keyOf, type CopyBehaviour, type CopySession, type ObjectKey } from '../registry';
import { axisAligned, flipLocal } from '../transform';

const hostInSet = (set: ReadonlySet<ObjectKey>, id: string): boolean => set.has(keyOf('equipment', id)) || set.has(keyOf('element', id));

/** The shape of the copy of a volume: a box when the transform keeps the axes and the volume is a box, else a prism. */
function shapeOf(session: CopySession, volume: Volume): SpaceShape {
  const t = session.transform;
  const corners: readonly Vec2[] = volume.polygon ?? [
    [volume.min[0], volume.min[1]],
    [volume.max[0], volume.min[1]],
    [volume.max[0], volume.max[1]],
    [volume.min[0], volume.max[1]],
  ];
  const lower = t.point(volume.min);
  const upper = t.point([volume.max[0], volume.max[1], volume.max[2]]);
  const zMin = Math.min(lower[2], upper[2]);
  const zMax = Math.max(lower[2], upper[2]);
  if (volume.polygon === undefined && axisAligned(t) !== null) {
    const a = t.point([volume.min[0], volume.min[1], 0]);
    const b = t.point([volume.max[0], volume.max[1], 0]);
    return { box: { min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), zMin], max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), zMax] } };
  }
  const mapped = corners.map((corner): Vec2 => {
    const point = t.point([corner[0], corner[1], 0]);
    return [point[0], point[1]];
  });
  return { prism: { polygon: t.kind === 'mirror' ? mapped.reverse() : mapped, zMin, zMax } };
}

function copySpaces(session: CopySession, ids: readonly string[]): string | undefined {
  const added: Space[] = [];
  for (const id of ids) {
    const space = spacesOf(getSpaces(session.source)).find((candidate) => candidate.id === id);
    if (space === undefined) continue;
    const current = getSpaces(session.doc);
    const taken = (name: string): boolean =>
      Object.values(current.spaces).some((other) => other.name === name) || added.some((other) => other.name === name);
    const choice = chooseTag(session, 'space', space.name, {}, taken, (isTaken) => bumpTag(space.name, isTaken));
    if ('problem' in choice) return choice.problem;
    const parent = space.parentId === undefined ? undefined : session.mapped.get(space.parentId);
    if (space.parentId !== undefined && parent === undefined)
      session.warnings.push(`${choice.tag}: its parent space ${space.parentId} was not copied; the copy has no parent`);
    const { shape: _shape, attachedTo, parentId: _parent, ...rest } = space;
    void _shape;
    void _parent;
    const host = attachedTo === undefined ? undefined : session.mapped.get(attachedTo.objectId);
    let copy: Space;
    if (attachedTo !== undefined && host !== undefined) {
      copy = {
        ...rest,
        id: nextId('space'),
        name: choice.tag,
        attachedTo: { ...attachedTo, objectId: host, offset: flipLocal(attachedTo.offset, session.flips.get(host) ?? null) },
      };
    } else {
      const volume = volumeOf(session.source as CadDocument, space);
      if (volume === null) {
        session.skipped.push({ object: space.name, kind: 'space', reason: 'its host no longer exists' });
        continue;
      }
      if (attachedTo !== undefined)
        session.warnings.push(
          `${choice.tag}: its host ${attachedTo.objectId} was not copied; the copy is a free volume at the transformed place`,
        );
      copy = { ...rest, id: nextId('space'), name: choice.tag, shape: shapeOf(session, volume) };
    }
    if (parent !== undefined) copy = { ...copy, parentId: parent };
    added.push(copy);
    session.mapped.set(space.id, copy.id);
    session.usedTags.add(copy.name);
    session.newTags.push(copy.name);
    session.created.push({ kind: 'space', from: space.id, id: copy.id, tag: copy.name });
  }
  if (added.length === 0) return undefined;
  const current = getSpaces(session.doc);
  session.doc = withSpaces(session.doc, {
    ...current,
    spaces: { ...current.spaces, ...Object.fromEntries(added.map((space) => [space.id, space])) },
    spaceOrder: [...current.spaceOrder, ...added.map((space) => space.id)],
  });
  return undefined;
}

export const spaceCopy: CopyBehaviour = {
  kind: 'space',
  order: 70,
  roots: (doc) => getSpaces(doc).spaceOrder.map((id) => keyOf('space', id)),
  claim: (doc, reference) =>
    spacesOf(getSpaces(doc))
      .filter((space) => space.id === reference || space.name === reference)
      .map((space) => keyOf('space', space.id)),
  expand: (doc, set) =>
    spacesOf(getSpaces(doc))
      .filter(
        (space) =>
          (space.attachedTo !== undefined && hostInSet(set, space.attachedTo.objectId)) ||
          (space.parentId !== undefined && set.has(keyOf('space', space.parentId))),
      )
      .map((space) => keyOf('space', space.id)),
  nodeIds: (_doc, id) => [id],
  tagOf: (doc, id) => own(getSpaces(doc).spaces, id)?.name,
  copy: copySpaces,
};
