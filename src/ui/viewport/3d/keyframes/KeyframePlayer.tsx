/**
 * Evaluates `document.keyframes` at the keyframe playhead into object poses (in-Canvas, renders null, ref-only work, R9). Under Play
 * (`animationPlaying`) the playhead runs and loops over the span of the keys; otherwise it sits where the timeline strip left it
 * (`keyframeTime`). Entities, group members, lights and cameras take the pose of core `documentAtKeyframes`; keyed colours go to the
 * keyframe tint layer, keyed light / lens values to the keyed scene store (LightObject, CameraObject), and the posed entities to
 * `keyframeBase` so the clip player composes its motion over them. The document is never written: it keeps the base pose. The playhead is mirrored into the store at 10 Hz
 * (not per frame) for the strip.
 */

import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { useStore, useViewportStore } from '@ui/store';
import { useTintStore } from '@ui/store/tintStore';
import { useKeyedSceneStore } from '@ui/store/keyedSceneStore';
import { documentAtKeyframes } from '@core/geometry/keyframePose';
import { composeAnimatedPoseInto, createAnimatedPose } from '@core/geometry/animationPose';
import { applyAnimatedPose } from '../animationMath';
import { markSceneMoved } from '../frameActivity';
import { SceneObjectCache } from '../sceneObjectCache';
import { advanceKeyframeTime, keyedColours, keyedSceneValues, keyedSubdocument, keyframeSpan, sameKeyedScene } from './keyframePlayback';
import { setKeyframeBase } from './keyframeBase';

const PUBLISH_EVERY_S = 0.1;
const NO_CONTRIBUTIONS: never[] = [];

export function KeyframePlayer(): null {
  const pose = useMemo(createAnimatedPose, []);
  const objectCache = useMemo(() => new SceneObjectCache(), []);
  const state = useRef({
    t: 0,
    published: 0,
    sincePublish: 0,
    applied: { time: Number.NaN, keyframes: null as unknown, entities: null as unknown },
    subdocument: null as ReturnType<typeof keyedSubdocument> | null,
    source: { keyframes: null as unknown, entities: null as unknown, groups: null as unknown },
    touched: new Set<string>(),
    tintSignature: '',
  });

  useFrame(({ scene, invalidate }, delta) => {
    const own = state.current;
    const { document } = useStore.getState();
    const { keyframes, entities, groups } = document;
    const keyed = keyframes !== undefined && Object.keys(keyframes).length > 0;

    if (!keyed) {
      if (own.touched.size > 0) {
        for (const id of own.touched) {
          const entity = entities[id];
          const object = objectCache.get(scene, id);
          if (entity === undefined || object === undefined) continue;
          composeAnimatedPoseInto(pose, entity.position, entity.rotation, NO_CONTRIBUTIONS);
          applyAnimatedPose(object, pose);
        }
        own.touched.clear();
        own.applied = { time: Number.NaN, keyframes: null, entities: null };
        markSceneMoved();
      }
      if (own.tintSignature !== '') {
        own.tintSignature = '';
        useTintStore.getState().setKeyframeTints(new Map());
      }
      setKeyframeBase(null);
      if (useKeyedSceneStore.getState().values.size > 0) useKeyedSceneStore.getState().setKeyedScene(new Map());
      return;
    }

    const viewport = useViewportStore.getState();
    if (viewport.keyframeTime !== own.published) {
      own.t = viewport.keyframeTime;
      own.published = viewport.keyframeTime;
    }
    const playing = viewport.animationPlaying;
    if (playing) {
      own.t = advanceKeyframeTime(own.t, delta, keyframeSpan(document));
      own.sincePublish += delta;
      invalidate();
    }
    if (playing ? own.sincePublish >= PUBLISH_EVERY_S : own.t !== own.published) {
      own.published = own.t;
      own.sincePublish = 0;
      viewport.setKeyframeTime(own.t);
    }

    const changed = own.applied.time !== own.t || own.applied.keyframes !== keyframes || own.applied.entities !== entities;
    if (!changed) return;
    own.applied = { time: own.t, keyframes, entities };
    if (
      own.source.keyframes !== keyframes ||
      own.source.entities !== entities ||
      own.source.groups !== groups ||
      own.subdocument === null
    ) {
      own.subdocument = keyedSubdocument(document);
      own.source = { keyframes, entities, groups };
    }
    const posed = documentAtKeyframes(own.subdocument, own.t);
    for (const [id, entity] of Object.entries(posed.entities)) {
      const object = objectCache.get(scene, id);
      if (object === undefined) continue;
      composeAnimatedPoseInto(pose, entity.position, entity.rotation, NO_CONTRIBUTIONS);
      applyAnimatedPose(object, pose);
      own.touched.add(id);
    }
    setKeyframeBase(posed.entities);
    markSceneMoved();

    const scene3 = keyedSceneValues(document, posed);
    if (!sameKeyedScene(scene3, useKeyedSceneStore.getState().values)) useKeyedSceneStore.getState().setKeyedScene(scene3);

    const colours = keyedColours(document, posed);
    const signature = [...colours].map(([id, colour]) => `${id}:${colour}`).join('|');
    if (signature !== own.tintSignature && (!playing || own.sincePublish === 0)) {
      own.tintSignature = signature;
      useTintStore.getState().setKeyframeTints(colours);
    }
  });

  return null;
}
