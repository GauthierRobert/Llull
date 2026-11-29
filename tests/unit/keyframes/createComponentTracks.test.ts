/** create_component and keyframe tracks: exact carry onto the instance (same world pose at several times), dangling report, purity. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { documentAtKeyframes } from '@core/geometry/keyframePose';
import { entityToTriangles } from '@core/geometry/entityTriangles';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { apply } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

type Vec = [number, number, number];
const TIMES = [0, 0.4, 1, 1.7, 2, 3];

/** All vertices of every 3D entity of `doc` in world space, instances expanded. */
function worldVertices(doc: CadDocument): (readonly number[])[] {
  return Object.values(doc.entities).flatMap((entity) => entityToTriangles(entity, doc).flatMap((triangle) => triangle));
}
const sortedKey = (vertices: (readonly number[])[]): string =>
  vertices
    .map((v) => v.map((c) => (Math.abs(c) < 1e-9 ? 0 : c).toFixed(6)).join(','))
    .sort()
    .join('|');

function keyedBox(
  pose: { position?: Vec; rotation?: Vec },
  keys: Record<string, [number, Vec | string, string?][]>,
): { doc: CadDocument; id: string } {
  const added = execute(createEmptyDocument(), 'add_box', { size: [2, 1, 3] });
  const id = added.affected[0]!;
  let doc: CadDocument = {
    ...added.document,
    entities: { ...added.document.entities, [id]: { ...added.document.entities[id]!, ...pose } as Entity },
  };
  for (const [property, list] of Object.entries(keys))
    for (const [t, value, interpolation] of list)
      doc = apply(doc, 'add_keyframe', { targetId: id, property, t, value, ...(interpolation === undefined ? {} : { interpolation }) });
  return { doc, id };
}

const expectSameWorldMotion = (before: CadDocument, after: CadDocument): void => {
  for (const t of TIMES)
    expect(sortedKey(worldVertices(documentAtKeyframes(after, t)))).toBe(sortedKey(worldVertices(documentAtKeyframes(before, t))));
};

describe('create_component carries keyframe tracks', () => {
  it('moves a position track onto the instance with the entity offset removed, for every interpolation', () => {
    const { doc, id } = keyedBox(
      { position: [5, -2, 1] },
      {
        position: [
          [0, [5, -2, 1], 'ease'],
          [1, [8, 0, 1], 'step'],
          [2, [8, 4, 6], 'linear'],
          [3, [0, 0, 0]],
        ],
      },
    );
    const result = execute(doc, 'create_component', { name: 'Part', entityIds: [id] });
    const instanceId = result.affected[0]!;
    const tracks = Object.values(result.document.keyframes ?? {});
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.targetId).toBe(instanceId);
    expect(tracks[0]?.id).toBe(Object.keys(doc.keyframes!)[0]);
    expect(tracks[0]?.keys[0]?.value).toEqual([0, 0, 0]);
    expect(result.summary).toContain('now drive the instance');
    expect(result.summary).not.toContain('KEY_TRACKS_DANGLING');
    expectSameWorldMotion(doc, result.document);
    expect((result as { data?: { keyTracks: { carried: string[]; dangling: unknown[] } } }).data?.keyTracks).toEqual({
      carried: [tracks[0]!.id],
      dangling: [],
    });
  });

  it('moves position and rotation tracks together when the entity pose is the identity (spins stay spins)', () => {
    const { doc, id } = keyedBox(
      {},
      {
        position: [
          [0, [0, 0, 0]],
          [2, [4, 0, 3]],
        ],
        rotation: [
          [0, [0, 0, 0]],
          [1, [0.5, 0, 1]],
          [3, [0, 0, 4 * Math.PI]],
        ],
      },
    );
    const result = execute(doc, 'create_component', { name: 'Spinner', entityIds: [id] });
    expect(Object.values(result.document.keyframes ?? {}).every((track) => track.targetId === result.affected[0])).toBe(true);
    expect(Object.keys(result.document.keyframes ?? {})).toHaveLength(2);
    expectSameWorldMotion(doc, result.document);
  });

  it('reports colour, offset-pose rotation and multi-entity tracks as dangling and leaves them untouched', () => {
    const colour = keyedBox(
      {},
      {
        position: [
          [0, [0, 0, 0]],
          [1, [1, 0, 0]],
        ],
        color: [
          [0, '#ff0000'],
          [1, '#00ff00'],
        ],
      },
    );
    const colourResult = execute(colour.doc, 'create_component', { name: 'C', entityIds: [colour.id] });
    const colourTrack = Object.values(colour.doc.keyframes!).find((track) => track.property === 'color')!;
    expect(colourResult.document.keyframes?.[colourTrack.id]?.targetId).toBe(colour.id);
    expect(colourResult.summary).toContain(`KEY_TRACKS_DANGLING: track(s) [${colourTrack.id}]`);
    const colourData = (colourResult as { data?: { warnings: { code: string; trackIds: string[] }[] } }).data;
    expect(colourData?.warnings).toMatchObject([{ code: 'KEY_TRACKS_DANGLING', trackIds: [colourTrack.id] }]);

    const offset = keyedBox(
      { position: [3, 0, 0] },
      {
        rotation: [
          [0, [0, 0, 0]],
          [1, [0, 0, 1]],
        ],
      },
    );
    const offsetResult = execute(offset.doc, 'create_component', { name: 'O', entityIds: [offset.id] });
    expect(offsetResult.document.keyframes).toEqual(offset.doc.keyframes);
    expect(offsetResult.summary).toContain('KEY_TRACKS_DANGLING');

    const other = execute(offset.doc, 'add_box', { size: [1, 1, 1] });
    const together = execute(other.document, 'create_component', { name: 'T', entityIds: [offset.id, other.affected[0]!] });
    expect(together.document.keyframes).toEqual(offset.doc.keyframes);
    const togetherData = (together as { data?: { keyTracks: { dangling: { reason: string }[] } } }).data;
    expect(togetherData?.keyTracks.dangling[0]?.reason).toContain('2 entities');
  });

  it('reports tracks of a dissolved group', () => {
    const { doc, id } = keyedBox({}, {});
    const second = execute(doc, 'add_box', { size: [1, 1, 1] });
    const grouped = apply(second.document, 'group_entities', { ids: [id, second.affected[0]!] });
    const groupId = Object.keys(grouped.groups)[0]!;
    const keyed = apply(grouped, 'add_keyframe', { targetId: groupId, property: 'position', t: 1, value: [1, 0, 0] });
    const result = execute(keyed, 'create_component', { name: 'G', entityIds: [id, second.affected[0]!] });
    expect(result.summary).toContain('KEY_TRACKS_DANGLING');
    const data = (result as { data?: { keyTracks: { dangling: { reason: string }[] } } }).data;
    expect(data?.keyTracks.dangling[0]?.reason).toContain('group was dissolved');
  });

  it('reports the rotation track of a surviving group whose centroid shifts, and leaves it on the group', () => {
    const grouped = (aPosition: Vec): { doc: CadDocument; a: string; groupId: string } => {
      const { doc, id: a } = keyedBox({ position: aPosition }, {});
      const second = execute(doc, 'add_box', { size: [1, 1, 1] });
      const withGroup = apply(second.document, 'group_entities', { ids: [a, second.affected[0]!] });
      const groupId = Object.keys(withGroup.groups)[0]!;
      const keyed = apply(withGroup, 'add_keyframe', { targetId: groupId, property: 'rotation', t: 0, value: [0, 0, 0] });
      return { doc: apply(keyed, 'add_keyframe', { targetId: groupId, property: 'rotation', t: 1, value: [0, 0, 1] }), a, groupId };
    };
    const shifted = grouped([10, 0, 0]);
    const groupTrack = Object.values(shifted.doc.keyframes!).find((track) => track.targetId === shifted.groupId)!;
    const result = execute(shifted.doc, 'create_component', { name: 'A', entityIds: [shifted.a] });
    expect(result.document.groups[shifted.groupId]).toBeDefined();
    expect(result.document.keyframes?.[groupTrack.id]).toEqual(groupTrack);
    const data = (result as { data?: { warnings: { code: string; trackIds: string[] }[]; keyTracks: { dangling: { reason: string }[] } } })
      .data;
    expect(data?.warnings).toMatchObject([{ code: 'KEY_TRACKS_DANGLING', trackIds: [groupTrack.id] }]);
    expect(data?.keyTracks.dangling[0]?.reason).toContain('group centroid shifts');
    expect(result.summary).toContain(`KEY_TRACKS_DANGLING: track(s) [${groupTrack.id}]`);

    const still = grouped([0, 0, 0]);
    const unshifted = execute(still.doc, 'create_component', { name: 'B', entityIds: [still.a] });
    expect((unshifted as { data?: unknown }).data).toBeUndefined();
    expect(unshifted.summary).not.toContain('KEY_TRACKS_DANGLING');
  });

  it('leaves documents without tracks of the moved entities as before (no data)', () => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    const result = execute(box.document, 'create_component', { name: 'Plain', entityIds: [box.affected[0]!] });
    expect((result as { data?: unknown }).data).toBeUndefined();
    expect(result.document.keyframes).toBeUndefined();
  });

  it('is pure', () => {
    const { doc, id } = keyedBox(
      { position: [1, 1, 1] },
      {
        position: [
          [0, [1, 1, 1]],
          [1, [2, 2, 2]],
        ],
      },
    );
    expectPure(doc, () => execute(doc, 'create_component', { name: 'P', entityIds: [id] }));
  });
});
