// Timeline strip (RV-M8): the key times of the selection on one scrubbable axis, a Key button and Delete key. Presentation +
// param gathering: add_keyframe / remove_keyframe through `dispatch`; the playhead is viewport state (keyframeTime), moving it
// dispatches nothing and the KeyframePlayer poses the scene from it.

import React from 'react';
import { keyIndexAt } from '@core/model/keyframes';
import { Icon } from '@ui/components/Icon';
import { useStore, useViewportStore } from '@ui/store';
import { keyframeSpan, keyTimesOf, tracksOfTargets } from './keyframePlayback';

/** Properties a Key press records for every selected entity. */
const KEYED_PROPERTIES = ['position', 'rotation'] as const;

const MIN_AXIS_S = 5;
const formatSeconds = (t: number): string => `${t.toFixed(2)} s`;

export function KeyframeTimeline(): React.ReactElement | null {
  const dispatch = useStore((s) => s.dispatch);
  const selection = useStore((s) => s.document.selection);
  const keyframes = useStore((s) => s.document.keyframes);
  const time = useViewportStore((s) => s.keyframeTime);
  const setTime = useViewportStore((s) => s.setKeyframeTime);
  const hasKeys = Object.keys(keyframes ?? {}).length > 0;
  if (selection.length === 0 && !hasKeys) return null;

  const document = keyframes === undefined ? {} : { keyframes };
  const span = keyframeSpan(document);
  const axis = Math.max(MIN_AXIS_S, Math.ceil(Math.max(span, time)));
  const keyTimes = keyTimesOf(document, selection);
  const removable = tracksOfTargets(document, selection).flatMap((track) => {
    const index = keyIndexAt(track.keys, time);
    return index < 0 ? [] : [{ targetId: track.targetId, property: track.property, t: track.keys[index]?.t ?? time }];
  });

  return (
    <div className="kf-timeline" role="group" aria-label="Keyframe timeline">
      <button
        type="button"
        className="btn btn--sm btn--primary"
        disabled={selection.length === 0}
        title={selection.length === 0 ? 'Select something to key' : 'Key the position and rotation of the selection at the playhead'}
        onClick={() => {
          for (const targetId of selection)
            for (const property of KEYED_PROPERTIES) dispatch('add_keyframe', { targetId, property, t: time });
        }}
      >
        <Icon name="plus" size={12} />
        Key
      </button>
      <div className="kf-timeline__track">
        <input
          className="kf-timeline__range"
          type="range"
          aria-label="Keyframe playhead"
          min={0}
          max={axis}
          step={0.01}
          value={Math.min(time, axis)}
          onChange={(event) => setTime(Number(event.target.value))}
        />
        {keyTimes.map((t) => (
          <button
            key={t}
            type="button"
            className="kf-timeline__key"
            style={{ left: `${(t / axis) * 100}%` }}
            aria-label={`Key at ${formatSeconds(t)}`}
            aria-pressed={Math.abs(t - time) <= 1e-9}
            onClick={() => setTime(t)}
          />
        ))}
      </div>
      <output className="kf-timeline__time" aria-label="Playhead time">
        {formatSeconds(time)}
      </output>
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        disabled={removable.length === 0}
        title="Delete the selection's keys at the playhead"
        onClick={() => {
          for (const key of removable) dispatch('remove_keyframe', key);
        }}
      >
        <Icon name="trash" size={12} />
        Delete key
      </button>
    </div>
  );
}
