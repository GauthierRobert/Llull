// Keyframed light and camera lens values at the keyframe playhead (UI-only, RV-M78-FU): `LightObject` and `CameraObject` lay them over the
// document entity they render. The document keeps its authored values; an empty map means "draw the entities as stored".

import { create } from 'zustand';

/** The keyable light / lens properties of one scene object at the playhead. */
export interface KeyedSceneValues {
  intensity?: number;
  lightColor?: string;
  coneAngle?: number;
  focalLength?: number;
  focusDistance?: number;
  fStop?: number;
}

type KeyedSceneMap = ReadonlyMap<string, KeyedSceneValues>;

interface KeyedSceneState {
  values: KeyedSceneMap;
  setKeyedScene(values: KeyedSceneMap): void;
}

const NONE: KeyedSceneMap = new Map();

export const useKeyedSceneStore = create<KeyedSceneState>()((set) => ({
  values: NONE,
  setKeyedScene: (values) => set({ values: values.size === 0 ? NONE : values }),
}));
