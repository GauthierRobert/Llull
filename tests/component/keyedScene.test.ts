// Keyed light / lens values and the keyframe base shared with the clip player (RV-M78-FU): pure derivation + stores, no r3f.
import { beforeEach, describe, expect, it } from 'vitest';
import { documentAtKeyframes } from '@core/geometry/keyframePose';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import type { Keyframe, KeyframeProperty, KeyframeTrack } from '@core/model/keyframes';
import { useKeyedSceneStore } from '@ui/store/keyedSceneStore';
import { keyedSceneValues, sameKeyedScene } from '@ui/viewport/3d/keyframes/keyframePlayback';
import { entitiesWithKeyframeBase, setKeyframeBase } from '@ui/viewport/3d/keyframes/keyframeBase';

const key = (t: number, value: Keyframe['value']): Keyframe => ({ t, value, interpolation: 'linear' });

function scene(): CadDocument {
  const track = (id: string, targetId: string, property: KeyframeProperty, keys: Keyframe[]): [string, unknown] => [
    id,
    { id, targetId, property, keys },
  ];
  const doc = createEmptyDocument();
  return {
    ...doc,
    entities: {
      lamp: {
        id: 'lamp',
        kind: 'light',
        lightType: 'spot',
        intensity: 100,
        lightColor: '#ffffff',
        coneAngle: 0.5,
        position: [0, 0, 5],
        rotation: [0, 0, 0],
      } as unknown as Entity,
      cam: {
        id: 'cam',
        kind: 'camera',
        focalLength: 35,
        focusDistance: 4,
        fStop: 8,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
      } as unknown as Entity,
      box: { id: 'box', kind: 'box', position: [0, 0, 0], rotation: [0, 0, 0] } as unknown as Entity,
    },
    keyframes: Object.fromEntries([
      track('k1', 'lamp', 'intensity', [key(0, 100), key(2, 300)]),
      track('k2', 'lamp', 'lightColor', [key(0, '#000000'), key(2, '#ffffff')]),
      track('k3', 'lamp', 'coneAngle', [key(0, 0.5), key(2, 1.5)]),
      track('k4', 'cam', 'focalLength', [key(0, 35), key(2, 85)]),
      track('k5', 'cam', 'focusDistance', [key(0, 4), key(2, 8)]),
      track('k6', 'cam', 'fStop', [key(0, 8), key(2, 2)]),
      track('k7', 'box', 'position', [key(0, [0, 0, 0] as never), key(2, [2, 0, 0] as never)]),
    ]) as Record<string, KeyframeTrack>,
  };
}

describe('keyedSceneValues', () => {
  it('reads every keyed light and lens property off the keyframe-posed document, and only those', () => {
    const doc = scene();
    const values = keyedSceneValues(doc, documentAtKeyframes(doc, 1));
    expect(values.get('lamp')).toMatchObject({ intensity: 200, coneAngle: 1 });
    expect(values.get('lamp')?.lightColor).toMatch(/^#[0-9a-f]{6}$/);
    expect(values.get('cam')).toEqual({ focalLength: 60, focusDistance: 6, fStop: 5 });
    expect(values.has('box')).toBe(false);
  });

  it('is empty for a document without keyframes and skips tracks whose target is gone', () => {
    const doc = scene();
    expect(keyedSceneValues({}, doc).size).toBe(0);
    const { lamp: _lamp, ...rest } = doc.entities;
    expect(keyedSceneValues(doc, { ...doc, entities: rest }).has('lamp')).toBe(false);
  });

  it('compares maps by content', () => {
    const doc = scene();
    const a = keyedSceneValues(doc, documentAtKeyframes(doc, 1));
    expect(sameKeyedScene(a, keyedSceneValues(doc, documentAtKeyframes(doc, 1)))).toBe(true);
    expect(sameKeyedScene(a, keyedSceneValues(doc, documentAtKeyframes(doc, 1.5)))).toBe(false);
    expect(sameKeyedScene(a, new Map())).toBe(false);
  });
});

describe('keyedSceneStore', () => {
  beforeEach(() => useKeyedSceneStore.setState(useKeyedSceneStore.getInitialState()));

  it('holds the keyed values and collapses an empty map to the shared empty one', () => {
    const empty = useKeyedSceneStore.getState().values;
    useKeyedSceneStore.getState().setKeyedScene(new Map([['lamp', { intensity: 5 }]]));
    expect(useKeyedSceneStore.getState().values.get('lamp')).toEqual({ intensity: 5 });
    useKeyedSceneStore.getState().setKeyedScene(new Map());
    expect(useKeyedSceneStore.getState().values).toBe(empty);
  });
});

describe('keyframe base for the clip player', () => {
  it('lays the posed entities over the document entities, cached while neither changes, and is the identity without a base', () => {
    const doc = scene();
    setKeyframeBase(null);
    expect(entitiesWithKeyframeBase(doc.entities)).toBe(doc.entities);
    const posed = documentAtKeyframes(doc, 1).entities;
    setKeyframeBase({ box: posed['box'] as Entity });
    const merged = entitiesWithKeyframeBase(doc.entities);
    expect(merged['box']).toBe(posed['box']);
    expect(merged['lamp']).toBe(doc.entities['lamp']);
    expect(entitiesWithKeyframeBase(doc.entities)).toBe(merged);
    setKeyframeBase(null);
  });
});
