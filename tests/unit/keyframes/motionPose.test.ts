/** documentAtMotion: keyframes pose the entity, auto clips act over that pose; click clips, untouched entities and purity. */
import { describe, expect, it } from 'vitest';
import { documentAtMotion } from '@core/geometry/motionPose';
import { createEmptyDocument, type Animation, type CadDocument, type Entity } from '@core/model/types';
import type { KeyframeTrack } from '@core/model/keyframes';
import { expectPure } from '../../helpers/expectNoOp';

const entity = (id: string, position: [number, number, number]): Entity =>
  ({ id, kind: 'box', position, rotation: [0, 0, 0], layerId: 'layer-0' }) as unknown as Entity;

const positionTrack: KeyframeTrack = {
  id: 'trk-1.1',
  targetId: 'a',
  property: 'position',
  keys: [
    { t: 0, value: [0, 0, 0], interpolation: 'linear' },
    { t: 2, value: [10, 0, 0], interpolation: 'linear' },
  ],
};

const clip = (over: Partial<Animation>): Animation => ({
  id: 'anim-1',
  targetId: 'a',
  targetKind: 'entity',
  channel: 'position',
  axis: [0, 0, 1],
  mode: 'oscillate',
  speed: 1,
  amplitude: 2,
  frequency: 0.25,
  trigger: 'auto',
  ...over,
});

function docWith(animations: Animation[], keyframes: KeyframeTrack[] = [positionTrack]): CadDocument {
  const doc = createEmptyDocument();
  return {
    ...doc,
    entities: { a: entity('a', [1, 1, 0]), b: entity('b', [5, 5, 5]) },
    animations: Object.fromEntries(animations.map((a) => [a.id, a])),
    keyframes: Object.fromEntries(keyframes.map((k) => [k.id, k])),
  };
}

describe('documentAtMotion', () => {
  it('adds the clip motion to the keyframed position instead of replacing it', () => {
    // t = 1: keyframes put a at x = 5, the oscillation adds 2 sin(2 pi 0.25) = 2 along +Z
    const posed = documentAtMotion(docWith([clip({})]), 1);
    const [x, y, z] = (posed.entities['a'] as Entity).position;
    expect(x).toBeCloseTo(5, 12);
    expect(y).toBeCloseTo(0, 12);
    expect(z).toBeCloseTo(2, 12);
  });

  it('turns a spin about the keyframed position', () => {
    const spin = clip({ channel: 'rotation', mode: 'spin', speed: Math.PI / 2, axis: [0, 0, 1] });
    const posed = documentAtMotion(docWith([spin]), 1);
    const entityAt = posed.entities['a'] as Entity;
    expect(entityAt.position[0]).toBeCloseTo(5, 12);
    expect(entityAt.rotation[2]).toBeCloseTo(Math.PI / 2, 12);
  });

  it('equals the keyframe pose when there is no clip, and the clip pose when there is no track', () => {
    const none = docWith([], [positionTrack]);
    expect((documentAtMotion(none, 1).entities['a'] as Entity).position).toEqual([5, 0, 0]);
    const noTrack = docWith([clip({})], []);
    expect((documentAtMotion(noTrack, 1).entities['a'] as Entity).position[2]).toBeCloseTo(2, 12);
  });

  it('leaves click clips and untouched entities alone and does not mutate the document', () => {
    const doc = docWith([clip({ trigger: 'click' })]);
    const posed = documentAtMotion(doc, 1);
    expect((posed.entities['a'] as Entity).position).toEqual([5, 0, 0]);
    expect(posed.entities['b']).toBe(doc.entities['b']);
    expectPure(doc, () => documentAtMotion(doc, 1));
  });
});
