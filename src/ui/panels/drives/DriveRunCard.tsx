// One driven motor of a run: its numbers (data.drives), the electrical series charts (current, voltage, winding temperature), the torque-speed
// chart at its joint and, on request, the sizing verdict (size_drive). Display only: every number is read from the query result.

import React, { useMemo } from 'react';
import { formatQuantity } from '@dynamics/index';
import type { Fact } from '@ui/panels/motorSummary';
import { SeriesChart } from '@ui/panels/SeriesChart';
import { StatusChip } from '@ui/panels/PanelParts';
import { Facts } from './Facts';
import { XyChart } from './XyChart';
import { torqueSpeedEnvelope } from '@dynamics/index';
import type { DatasheetMotor } from '@core/model/drives';
import { torqueSpeedLines, type DriveRunView, type SizingView } from './driveData';

const q = formatQuantity;
const percent = (fraction: number): string => `${q(fraction * 100)} %`;

/** What the current series is, per kind (as simulate_motion defines it). */
const CURRENT_NAME: Readonly<Record<DatasheetMotor['kind'], string>> = {
  dc: 'winding current',
  pmsm: 'phase-current amplitude',
  stepper: 'phase current',
  induction: 'load current I2 (RMS)',
};

/** The numbers of one motor's run as label / value rows. */
export function runFacts(run: DriveRunView, kind: DatasheetMotor['kind'] | undefined): Fact[] {
  const current = kind === undefined ? 'current' : CURRENT_NAME[kind];
  const rows: Fact[] = [
    { label: `Peak ${current}`, value: `${q(run.peak.currentA)} A` },
    { label: `RMS ${current}`, value: `${q(run.rms.currentA)} A` },
    { label: `Final ${current}`, value: `${q(run.final.currentA)} A` },
    { label: 'Peak voltage', value: `${q(run.peak.voltageV)} V` },
    { label: 'Peak joint torque', value: `${q(run.peak.jointTorqueNm)} N·m` },
    { label: 'RMS joint torque', value: `${q(run.rms.jointTorqueNm)} N·m` },
    { label: 'Peak shaft speed', value: `${q(run.peak.shaftSpeedRpm)} rpm` },
    { label: 'Peak electrical power', value: `${q(run.peak.electricalPowerW)} W` },
  ];
  if (run.limitedSamples > 0) rows.push({ label: 'Current / bus limited', value: `${run.limitedSamples} samples` });
  if (run.tracking !== null)
    rows.push({
      label: 'Tracking error',
      value: `${q(run.tracking.rmsError)} rms, ${q(run.tracking.peakError)} peak ${run.tracking.unit}`,
    });
  if (run.stepper !== null)
    rows.push({
      label: 'Steps lost',
      value:
        run.stepper.lostSteps === 0 && run.stepper.peakLostSteps === 0
          ? `none (peak lag ${q(run.stepper.peakLagDeg)}°)`
          : `${run.stepper.lostSteps} at the end, peak ${run.stepper.peakLostSteps}${run.stepper.firstLostS === null ? '' : `, first at ${q(run.stepper.firstLostS)} s`}`,
    });
  return rows;
}

function Sizing({ sizing }: { sizing: SizingView }): React.ReactElement {
  const incomplete = sizing.notEvaluated.length > 0;
  const tone = sizing.verdict === 'over' ? 'bad' : sizing.verdict === 'marginal' || incomplete ? 'warn' : 'ok';
  return (
    <div className="drive-sizing" data-testid={`drive-sizing-${sizing.motor}`}>
      <StatusChip tone={tone} text={`Sizing: ${sizing.verdict}`} testId={`drive-sizing-verdict-${sizing.motor}`} />
      {sizing.limiting !== null && (
        <span className="panel__row-meta">
          limited by {sizing.limiting.factor.replaceAll('_', ' ')} ({sizing.limiting.margin >= 0 ? '+' : ''}
          {percent(sizing.limiting.margin)} margin)
        </span>
      )}
      <Facts
        testId={`drive-margins-${sizing.motor}`}
        facts={[
          ...sizing.margins.map((m) => ({ label: `Margin ${m.factor.replaceAll('_', ' ')}`, value: percent(m.margin) })),
          ...(sizing.peakWindingC === null ? [] : [{ label: 'Peak winding temperature', value: `${q(sizing.peakWindingC)} °C` }]),
        ]}
      />
      {incomplete && (
        <ul className="drive-truth__items" data-testid={`drive-not-evaluated-${sizing.motor}`}>
          {sizing.notEvaluated.map((entry) => (
            <li key={entry} data-status="not_run">
              Not evaluated: {entry}
            </li>
          ))}
        </ul>
      )}
      <p className="panel__row-meta">Computed by llull, not approved: a qualified engineer must review.</p>
      {sizing.findings.length > 0 && (
        <ul className="drive-truth__items">
          {sizing.findings.map((finding) => (
            <li key={finding.code} data-status={finding.status}>
              <strong>{finding.code}</strong> ({finding.status}) {finding.fix}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface CardProps {
  readonly run: DriveRunView;
  readonly motor: DatasheetMotor | undefined;
  readonly sizing: SizingView | string | undefined;
  readonly sizingBusy: boolean;
  readonly onSize: () => void;
}

export function DriveRunCard({ run, motor, sizing, sizingBusy, onSize }: CardProps): React.ReactElement {
  const series = run.series;
  const facts = useMemo(() => runFacts(run, motor?.kind), [run, motor]);
  const envelope = useMemo(() => (motor === undefined ? [] : torqueSpeedEnvelope(motor)), [motor]);
  const lines = useMemo(() => torqueSpeedLines(run, envelope), [run, envelope]);
  const winding =
    series?.windingC === undefined
      ? null
      : [
          { id: 'winding', label: 'winding', values: series.windingC },
          ...(run.limits?.windingMaxC === undefined
            ? []
            : [{ id: 'limit', label: 'limit', values: series.times.map(() => run.limits?.windingMaxC ?? 0) }]),
        ];
  return (
    <div className="drive-run" data-testid={`drive-run-${run.id}`}>
      <p className="panel__row-meta">
        <strong>{run.id}</strong> · {run.mode}
        {run.profile === null ? '' : ` · ${run.profile}`}{' '}
        <StatusChip
          tone={run.verified && (run.sourceGrade === 'A' || run.sourceGrade === 'B') ? 'ok' : 'warn'}
          text={
            run.verified
              ? `datasheet consistent (check_motor_data) · grade ${run.sourceGrade}`
              : `datasheet inconsistent or accepted · grade ${run.sourceGrade}`
          }
          testId={`drive-verified-${run.id}`}
        />
      </p>
      <Facts facts={facts} testId={`drive-numbers-${run.id}`} />
      {series !== null && (
        <>
          <SeriesChart
            xs={series.times}
            cursor={0}
            unit="A"
            title={`${run.id} current`}
            testId={`drive-current-${run.id}`}
            series={[{ id: 'current', values: series.currentA }]}
          />
          <SeriesChart
            xs={series.times}
            cursor={0}
            unit="V"
            title={`${run.id} voltage`}
            testId={`drive-voltage-${run.id}`}
            series={[{ id: 'voltage', values: series.voltageV }]}
          />
          {winding !== null && (
            <SeriesChart
              xs={series.times}
              cursor={0}
              unit="°C"
              title={`${run.id} winding temperature`}
              testId={`drive-thermal-${run.id}`}
              series={winding}
            />
          )}
          <XyChart
            lines={lines}
            title={`${run.id} torque-speed at the motor shaft`}
            xUnit="rpm"
            yUnit="N·m"
            testId={`drive-torque-speed-${run.id}`}
          />
          {envelope.length === 0 && (
            <p className="panel__row-meta" data-testid={`drive-envelope-missing-${run.id}`}>
              Torque-speed envelope not drawn: the motor is no longer in the model.
            </p>
          )}
        </>
      )}
      <button type="button" className="btn btn--sm btn--ghost" disabled={sizingBusy} onClick={onSize} data-testid={`drive-size-${run.id}`}>
        {sizingBusy ? 'Sizing…' : 'Size the drive'}
      </button>
      {typeof sizing === 'string' && (
        <p className="panel__error" role="alert" data-testid={`drive-sizing-error-${run.id}`}>
          {sizing}
        </p>
      )}
      {sizing !== undefined && typeof sizing !== 'string' && <Sizing sizing={sizing} />}
    </div>
  );
}
