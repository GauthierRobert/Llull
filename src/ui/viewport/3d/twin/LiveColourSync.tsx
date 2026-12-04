// In-Canvas sync adapter (renders null): polls the read-only `sample_live_values` command through the backend (POST /command; only it holds
// the series store, so nothing is polled while disconnected) and publishes the colours as the render-only live tint layer. Live mode polls at 1 Hz; replay mode samples at the
// scrub head whenever it moves (latest request wins). Never dispatches, never touches the document.

import { useEffect, useMemo } from 'react';
import { useStore } from '@ui/store';
import { useTintStore } from '@ui/store/tintStore';
import { useTwinPlaybackStore } from '@ui/store/twinPlaybackStore';
import { runHostQuery } from '@ui/panels/analysis/useHostQuery';
import { liveTintsFromRows, parseSampleRows } from '@ui/panels/twin/liveTints';
import { latestWins } from './latestWins';

const LIVE_POLL_MS = 1000;

/** `at` of the next reading: the scrub head in replay mode (none yet: the committed head), nothing in live mode. */
export function sampleAt(replay: { readonly atMs: number } | undefined, headMs: number | null): number | undefined {
  return replay === undefined ? undefined : (headMs ?? replay.atMs);
}

export function LiveColourSync(): null {
  const twin = useStore((s) => s.document.twin);
  const replay = twin?.playback;
  const connected = useStore((s) => s.liveStatus === 'connected');
  const active = connected && twin?.activeColourMapId !== undefined && Object.keys(twin.bindings).length > 0;
  const staleColour = twin?.activeColourMapId === undefined ? undefined : twin.colourMaps[twin.activeColourMapId]?.staleColour;
  const headMs = useTwinPlaybackStore((s) => s.headMs);
  const at = sampleAt(replay, headMs);
  const live = replay === undefined;
  // a new twin slice (binding / map edit) re-samples; the head moving re-samples in replay mode
  const sampler = useMemo(
    () =>
      latestWins(async (atMs: number | undefined): Promise<void> => {
        const answer = await runHostQuery('sample_live_values', atMs === undefined ? {} : { at: atMs });
        const rows = answer.isError ? null : parseSampleRows(answer.data);
        useTwinPlaybackStore
          .getState()
          .setSampleStatus({ summary: answer.summary, isError: answer.isError || rows === null, rows: rows ?? [] });
        useTintStore.getState().setLiveTints(rows === null ? new Map() : liveTintsFromRows(rows, staleColour));
      }),
    [staleColour],
  );

  useEffect(() => {
    if (!active) {
      useTintStore.getState().setLiveTints(new Map());
      useTwinPlaybackStore.getState().setSampleStatus(null);
      return;
    }
    sampler.request(at);
    if (!live) return () => sampler.cancel();
    const timer = setInterval(() => sampler.request(undefined), LIVE_POLL_MS);
    return () => {
      clearInterval(timer);
      sampler.cancel();
    };
  }, [active, live, at, sampler, twin]);

  useEffect(() => () => useTintStore.getState().setLiveTints(new Map()), []);
  return null;
}
