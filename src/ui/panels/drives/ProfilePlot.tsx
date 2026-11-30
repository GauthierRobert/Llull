// A stored motion profile drawn over its time (evaluate_motion_profile, a read-only query on the document): the value in its own unit,
// with the duration and the peak velocity / acceleration the command reports.

import React, { useMemo } from 'react';
import type { MotionProfile } from '@core/model/drives';
import { formatQuantity } from '@dynamics/index';
import { runQuery } from '@ui/services/localQuery';
import { SeriesChart } from '@ui/panels/SeriesChart';

interface Plot {
  readonly times: number[];
  readonly values: number[];
  readonly durationS: number;
  readonly peakVelocity: number;
  readonly peakAcceleration: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function readPlot(data: unknown): Plot | null {
  if (!isRecord(data) || !Array.isArray(data['samples']) || typeof data['durationS'] !== 'number') return null;
  const times: number[] = [];
  const values: number[] = [];
  for (const sample of data['samples'] as unknown[]) {
    if (!isRecord(sample) || typeof sample['t'] !== 'number' || typeof sample['value'] !== 'number') return null;
    times.push(sample['t']);
    values.push(sample['value']);
  }
  const peaks = isRecord(data['peaks']) ? data['peaks'] : {};
  const peak = (key: string): number => (typeof peaks[key] === 'number' ? peaks[key] : 0);
  return { times, values, durationS: data['durationS'], peakVelocity: peak('velocity'), peakAcceleration: peak('acceleration') };
}

export function ProfilePlot({ profile }: { profile: MotionProfile }): React.ReactElement | null {
  const plot = useMemo(() => readPlot(runQuery('evaluate_motion_profile', { profile: profile.id, samples: 121 }).data), [profile]);
  if (plot === null) return null;
  return (
    <>
      <SeriesChart
        xs={plot.times}
        cursor={0}
        unit={profile.unit}
        title={`Profile ${profile.id} over time`}
        testId={`profile-plot-${profile.id}`}
        series={[{ id: profile.id, values: plot.values, label: profile.quantity }]}
      />
      <p className="panel__row-meta" data-testid={`profile-peaks-${profile.id}`}>
        {formatQuantity(plot.durationS)} s · peak speed {formatQuantity(plot.peakVelocity)} {profile.unit}/s · peak acceleration{' '}
        {formatQuantity(plot.peakAcceleration)} {profile.unit}/s²
      </p>
    </>
  );
}
