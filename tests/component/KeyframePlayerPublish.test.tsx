// KeyframePlayer publishes keyed light / lens values under the 10 Hz playhead gate while playing, never per frame (react R9), and flushes the
// last value on pause.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import * as THREE from 'three';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import type { Keyframe, KeyframeTrack } from '@core/model/keyframes';
import { useStore, useViewportStore } from '@ui/store';
import { useKeyedSceneStore } from '@ui/store/keyedSceneStore';

type FrameCallback = (state: { scene: THREE.Object3D; invalidate: () => void }, delta: number) => void;
const frames: { callback: FrameCallback | null } = { callback: null };

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: FrameCallback) => {
    frames.callback = callback;
  },
}));

const { KeyframePlayer } = await import('@ui/viewport/3d/keyframes/KeyframePlayer');

const key = (t: number, value: number): Keyframe => ({ t, value, interpolation: 'linear' });

function keyedLamp(): CadDocument {
  const doc = createEmptyDocument();
  const lamp = {
    id: 'lamp',
    kind: 'light',
    lightType: 'spot',
    intensity: 100,
    lightColor: '#ffffff',
    coneAngle: 0.5,
    position: [0, 0, 5],
    rotation: [0, 0, 0],
  } as unknown as Entity;
  const track = { id: 'k1', targetId: 'lamp', property: 'intensity', keys: [key(0, 100), key(2, 300)] } as KeyframeTrack;
  return { ...doc, entities: { lamp }, keyframes: { k1: track } };
}

describe('KeyframePlayer keyed scene publishing', () => {
  const scene = new THREE.Scene();
  const tick = (delta: number): void => frames.callback?.({ scene, invalidate: () => undefined }, delta);

  beforeEach(() => {
    useKeyedSceneStore.setState(useKeyedSceneStore.getInitialState());
    useStore.setState({ document: keyedLamp() });
    useViewportStore.setState({ keyframeTime: 0, animationPlaying: false });
  });
  afterEach(() => useViewportStore.setState({ animationPlaying: false }));

  it('writes the keyed scene store at most every 0.1 s while playing, not every frame', () => {
    render(<KeyframePlayer />);
    tick(0);
    let writes = 0;
    const unsubscribe = useKeyedSceneStore.subscribe(() => (writes += 1));
    useViewportStore.setState({ animationPlaying: true });
    for (let frame = 0; frame < 60; frame += 1) tick(1 / 60);
    unsubscribe();
    expect(writes).toBeGreaterThan(0);
    expect(writes).toBeLessThanOrEqual(11);
  });

  it('publishes the value at the playhead when paused, and at once on a seek', () => {
    render(<KeyframePlayer />);
    useViewportStore.setState({ animationPlaying: true });
    tick(0);
    tick(0.05);
    tick(0.03);
    useViewportStore.setState({ animationPlaying: false });
    tick(0);
    const t = useViewportStore.getState().keyframeTime;
    expect(t).toBeCloseTo(0.08, 6);
    expect(useKeyedSceneStore.getState().values.get('lamp')?.intensity).toBeCloseTo(100 + 100 * t, 6);
    useViewportStore.setState({ keyframeTime: 1 });
    tick(0);
    expect(useKeyedSceneStore.getState().values.get('lamp')?.intensity).toBeCloseTo(200, 6);
  });
});
