// Tilt servos of one flown run: per tilting rotor the final and peak angle, servo energy (electrical, mechanical), peak hinge moment and stall
// time; the servo-saturation warning sits under its rotor, the mixer-fallback warning under the controller line; the angle series are plotted.

import React from 'react';
import { PanelSection } from '@ui/panels/PanelParts';
import { SeriesChart } from '@ui/panels/SeriesChart';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { formatSi } from '@lib/siText';
import { sampleIndexAt, type FlightRunView } from './flightData';
import type { TiltRotorResult } from './tiltData';

const deg = (value: number): string => `${+value.toFixed(2)}°`;

function metrics(rotor: TiltRotorResult): string[] {
  const items = [`final ${deg(rotor.finalDeg)}`];
  if (rotor.peakDeg !== null) items.push(`peak ${deg(rotor.peakDeg)}`);
  if (rotor.servoEnergyJ !== null) items.push(`electrical ${formatSi(rotor.servoEnergyJ, 'J')}`);
  if (rotor.servoMechanicalEnergyJ !== null) items.push(`mechanical ${formatSi(rotor.servoMechanicalEnergyJ, 'J')}`);
  if (rotor.peakHingeMomentNm !== null) items.push(`peak hinge ${formatSi(rotor.peakHingeMomentNm, 'N·m')}`);
  if (rotor.servoStallTimeS !== null) items.push(`stall time ${+rotor.servoStallTimeS.toFixed(3)} s`);
  return items;
}

const saturationOf = (warnings: readonly string[], rotorId: string): string[] =>
  warnings.filter((warning) => warning.startsWith('FLT_TILT_SERVO_SATURATED') && warning.includes(`'${rotorId}'`));

export function FlightTiltResult({ run }: { run: FlightRunView }): React.ReactElement | null {
  const cursor = useFlightViewStore((state) => state.cursor);
  const setCursor = useFlightViewStore((state) => state.setCursor);
  const fallback = run.warnings.filter((warning) => warning.startsWith('FLT_MIXER_TILT_FALLBACK'));
  if (run.tiltRotors.length === 0 && fallback.length === 0) return null;
  const plotted = run.tiltRotors.filter((rotor) => rotor.series.length === run.times.length && rotor.series.length > 1);
  const time = run.times[Math.min(cursor, run.times.length - 1)] ?? 0;
  return (
    <PanelSection
      title="Tilt servos"
      count={run.tiltRotors.length}
      countLabel={`${run.tiltRotors.length} tilting rotors`}
      testId="flight-tilt"
    >
      {run.tiltRotors.map((rotor) => (
        <div key={rotor.rotorId} data-testid={`tilt-result-${rotor.rotorId}`}>
          <p className="flight__tilt-result">
            <strong>{rotor.rotorId}</strong> · {metrics(rotor).join(' · ')}
          </p>
          {saturationOf(run.warnings, rotor.rotorId).map((warning) => (
            <p key={warning} className="flight__tilt-result flight__tilt-warn" role="alert" data-testid={`tilt-saturated-${rotor.rotorId}`}>
              {warning}
            </p>
          ))}
        </div>
      ))}
      {fallback.map((warning) => (
        <p key={warning} className="flight__tilt-result flight__tilt-warn" role="alert" data-testid="tilt-mixer-fallback">
          Controller: {warning}
          {run.mixerFallbackTicks > 0 && ` (${run.mixerFallbackTicks} updates)`}
        </p>
      ))}
      {plotted.length > 0 && (
        <SeriesChart
          title="Tilt angle"
          testId="flight-chart-servo-tilt"
          xs={run.times}
          series={plotted.map((rotor) => ({ id: rotor.rotorId, values: [...rotor.series], label: rotor.rotorId }))}
          unit="°"
          cursor={time}
          onSeek={(seconds) => setCursor(sampleIndexAt(run.times, seconds))}
        />
      )}
    </PanelSection>
  );
}
