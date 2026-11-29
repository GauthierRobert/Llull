// Live / replay (RV-M7). Replay is a document mode (replay_time_range / clear_replay: two commands). The playback head itself is UI
// state: dragging or playing the scrubber moves `headMs` in the playback store and the viewport samples at it, with no command per
// frame; one replay_time_range commits the head when a scrub or play ends, so renders paint at it.

import React, { useEffect, useRef, useState } from 'react';
import { formatDataTime, parseDataTime } from '@lib/dataTime';
import { Icon } from '@ui/components/Icon';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';
import { useTwinPlaybackStore } from '@ui/store/twinPlaybackStore';
import { advanceHead, dataRangeOf } from './dataRange';

const SPEEDS = [1, 10, 60, 600] as const;
const TICK_MS = 100;

export function ReplaySection(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const twin = useStore((s) => s.document.twin);
  const playback = twin?.playback;
  const extent = dataRangeOf(Object.values(twin?.sources ?? {}));
  const headMs = useTwinPlaybackStore((s) => s.headMs);
  const playing = useTwinPlaybackStore((s) => s.playing);
  const status = useTwinPlaybackStore((s) => s.sampleStatus);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [speed, setSpeed] = useState<number>(1);
  const head = headMs ?? playback?.atMs ?? 0;
  const headRef = useRef(head);
  headRef.current = head;

  const range = (): { fromMs: number; toMs: number } | null => {
    const fromMs = from.trim() === '' ? extent?.fromMs : parseDataTime(from);
    const toMs = to.trim() === '' ? extent?.toMs : parseDataTime(to);
    return fromMs === null || fromMs === undefined || toMs === null || toMs === undefined || !(fromMs < toMs) ? null : { fromMs, toMs };
  };
  const commit = (atMs: number): void => {
    if (playback === undefined) return;
    dispatch('replay_time_range', { from: playback.fromMs, to: playback.toMs, at: atMs, speed });
  };
  const enter = (): void => {
    const chosen = range();
    if (chosen === null) return;
    useTwinPlaybackStore.getState().setHeadMs(chosen.fromMs);
    dispatch('replay_time_range', { from: chosen.fromMs, to: chosen.toMs, at: chosen.fromMs, speed });
  };
  const leave = (): void => {
    useTwinPlaybackStore.setState({ headMs: null, playing: false });
    dispatch('clear_replay', {});
  };

  const toMs = playback?.toMs;
  useEffect(() => {
    if (!playing || toMs === undefined) return;
    const timer = setInterval(() => {
      const next = advanceHead(headRef.current, TICK_MS, speed, toMs);
      useTwinPlaybackStore.getState().setHeadMs(next);
      if (next >= toMs) useTwinPlaybackStore.getState().setPlaying(false);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [playing, speed, toMs]);

  const wasPlaying = useRef(false);
  useEffect(() => {
    if (wasPlaying.current && !playing) commit(headRef.current);
    wasPlaying.current = playing;
    // commit once when playback stops; `commit` closes over the playback that is current then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  return (
    <PanelSection title="Time" testId="twin-replay" hint="Live follows the latest sample; replay reads the data at a moment you scrub to.">
      <div className="twin-mode" role="group" aria-label="Data mode">
        <button
          type="button"
          className="btn btn--sm"
          aria-pressed={playback === undefined}
          onClick={leave}
          disabled={playback === undefined}
        >
          Live
        </button>
        <button type="button" className="btn btn--sm" aria-pressed={playback !== undefined} onClick={enter} disabled={range() === null}>
          Replay
        </button>
      </div>
      {playback === undefined ? (
        <>
          <LabeledInput
            label="From"
            type="text"
            value={from}
            onChange={setFrom}
            placeholder={extent === null ? 'ISO-8601 or epoch ms' : formatDataTime(extent.fromMs)}
          />
          <LabeledInput
            label="To"
            type="text"
            value={to}
            onChange={setTo}
            placeholder={extent === null ? 'ISO-8601 or epoch ms' : formatDataTime(extent.toMs)}
          />
        </>
      ) : (
        <div className="twin-scrub">
          <div className="twin-scrub__row">
            <button
              type="button"
              className="icon-btn"
              aria-label={playing ? 'Pause replay' : 'Play replay'}
              aria-pressed={playing}
              onClick={() => {
                if (!playing && head >= playback.toMs) useTwinPlaybackStore.getState().setHeadMs(playback.fromMs);
                useTwinPlaybackStore.getState().setPlaying(!playing);
              }}
            >
              <Icon name={playing ? 'pause' : 'play'} size={14} />
            </button>
            <input
              className="twin-scrub__range"
              type="range"
              aria-label="Replay head"
              min={playback.fromMs}
              max={playback.toMs}
              step={Math.max(1, (playback.toMs - playback.fromMs) / 2000)}
              value={head}
              onChange={(event) => useTwinPlaybackStore.getState().setHeadMs(Number(event.target.value))}
              onPointerUp={() => commit(head)}
              onKeyUp={() => commit(head)}
            />
            <select aria-label="Replay speed" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
              {SPEEDS.map((value) => (
                <option key={value} value={value}>
                  {value}x
                </option>
              ))}
            </select>
          </div>
          <output className="twin-scrub__time" aria-label="Replay time">
            {formatDataTime(head)}
          </output>
        </div>
      )}
      <StatusLine text={status?.summary ?? ''} testId="twin-sample-status" />
    </PanelSection>
  );
}
