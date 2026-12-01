// One flown run: verdict, headline numbers, warnings, tracking charts with the replay cursor, and the verdict's checks.

import React from 'react';
import { PanelSection, StatusChip, KpiStrip, type Kpi } from '@ui/panels/PanelParts';
import { SeriesChart } from '@ui/panels/SeriesChart';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { formatSi } from '@lib/siText';
import { FlightTiltResult } from './FlightTiltResult';
import { isTiltWarning } from './tiltData';
import { axisSeries, checkLabel, checkTone, sampleIndexAt, verdictTone, type FlightReportView, type FlightRunView } from './flightData';

const fixed = (value: number, digits: number): string => value.toFixed(digits);

function kpis(run: FlightRunView): Kpi[] {
  const items: Kpi[] = [
    { key: 'tilt', label: 'Max tilt', value: `${fixed(run.maxTiltDeg, 2)}°`, sub: `rate ${fixed(run.maxRateDegS, 1)} °/s` },
    {
      key: 'error',
      label: 'Final error',
      value: formatSi(run.finalPositionErrorM, 'm'),
      sub: `rms ${formatSi(run.rmsPositionErrorM, 'm')}`,
    },
    { key: 'power', label: 'Shaft power', value: formatSi(run.meanShaftPowerW, 'W'), sub: 'mean' },
    { key: 'mass', label: 'Mass', value: `${fixed(run.massKg, 3)} kg` },
  ];
  if (run.thrustToWeight !== null) items.push({ key: 'tw', label: 'Thrust / weight', value: fixed(run.thrustToWeight, 2) });
  if (run.saturationFraction !== null)
    items.push({
      key: 'saturation',
      label: 'Saturation',
      value: `${fixed(run.saturationFraction * 100, 1)} %`,
      sub: 'of controller updates',
    });
  if (run.recoveryTimeS !== null) items.push({ key: 'recovery', label: 'Recovery', value: `${fixed(run.recoveryTimeS, 2)} s` });
  return items;
}

function ReplayCharts({ run }: { run: FlightRunView }): React.ReactElement | null {
  const cursor = useFlightViewStore((s) => s.cursor);
  const setCursor = useFlightViewStore((s) => s.setCursor);
  if (run.times.length < 2) return null;
  const [x, y, z] = axisSeries(run.positionM);
  const time = run.times[Math.min(cursor, run.times.length - 1)] ?? 0;
  const seek = (seconds: number): void => setCursor(sampleIndexAt(run.times, seconds));
  return (
    <PanelSection title="Trajectory" testId="flight-trajectory">
      <SeriesChart
        title="Position offset"
        testId="flight-chart-position"
        xs={run.times}
        series={[
          { id: 'x', values: x, label: 'x' },
          { id: 'y', values: y, label: 'y' },
          { id: 'z', values: z, label: 'z' },
        ]}
        unit="m"
        cursor={time}
        onSeek={seek}
      />
      <SeriesChart
        title="Thrust-axis tilt"
        testId="flight-chart-tilt"
        xs={run.times}
        series={[{ id: 'tilt', values: [...run.tiltDeg], label: 'tilt' }]}
        unit="°"
        cursor={time}
        onSeek={seek}
      />
      <label className="flight__scrub">
        <span>t = {fixed(time, 2)} s</span>
        <input
          type="range"
          min={0}
          max={run.times.length - 1}
          step={1}
          value={Math.min(cursor, run.times.length - 1)}
          onChange={(event) => setCursor(Number(event.target.value))}
          aria-label="Replay time"
          data-testid="flight-scrub"
        />
      </label>
    </PanelSection>
  );
}

function Checks({ report }: { report: FlightReportView }): React.ReactElement {
  return (
    <PanelSection title="Checks" count={report.checks.length} countLabel={`${report.checks.length} checks`} testId="flight-checks">
      <ul className="flight__checks">
        {report.checks.map((check) => (
          <li key={check.name} className="flight__check" data-testid={`flight-check-${check.name}`} title={check.note}>
            <StatusChip tone={checkTone(check.status)} text={check.status === 'not_applicable' ? 'n/a' : check.status} />
            <span className="flight__check-name">{checkLabel(check.name)}</span>
            <span className="flight__check-value">
              {check.value === null ? '' : `${+check.value.toPrecision(3)} ${check.comparison} ${check.limit}`}
            </span>
          </li>
        ))}
      </ul>
    </PanelSection>
  );
}

export function FlightResult({
  run,
  report,
  stale,
}: {
  run: FlightRunView;
  report: FlightReportView | null;
  stale: boolean;
}): React.ReactElement {
  return (
    <div data-testid="flight-result">
      <div className="flight__verdict">
        {report !== null && <StatusChip tone={verdictTone(report.verdict)} text={report.verdict} testId="flight-verdict" />}
        {run.unverified && <StatusChip tone="warn" text="unverified inputs" testId="flight-unverified" />}
        {stale && <StatusChip tone="warn" text="stale: the document changed" testId="flight-stale" />}
        <span className="flight__verdict-meta">
          {run.scenarioId} · {run.durationS} s · {run.samples} samples
        </span>
      </div>
      <KpiStrip items={kpis(run)} label="Flight metrics" />
      {run.warnings.some((warning) => !isTiltWarning(warning)) && (
        <ul className="flight__warnings" aria-label="Flight warnings" data-testid="flight-warnings">
          {run.warnings
            .filter((warning) => !isTiltWarning(warning))
            .map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
        </ul>
      )}
      <ReplayCharts run={run} />
      <FlightTiltResult run={run} />
      {report !== null && <Checks report={report} />}
    </div>
  );
}
