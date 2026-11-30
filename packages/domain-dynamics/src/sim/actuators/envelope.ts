/** Torque-speed limit lines of a datasheet motor on its shaft (rpm, N·m): the curve of its kind, for plot_simulation and the Drives panel. Pure. */

import type { DatasheetMotor } from '@core/model/drives';
import type { XySeries } from '../driveCharts';
import { inductionCurve, pmsmCurve, stepperCurve } from './curves';

/** DC: the line at the nominal voltage (stall to no-load speed) and the peak / continuous torque; the other kinds: their own envelope / pull-out / torque-slip curve. */
export function torqueSpeedEnvelope(motor: DatasheetMotor): XySeries[] {
  const id = motor.id;
  if (motor.kind === 'pmsm') return [pmsmCurve(motor, id)];
  if (motor.kind === 'stepper') return [stepperCurve(motor, id)];
  if (motor.kind === 'induction') return [inductionCurve(motor, id)];
  const sheet = motor.datasheet;
  const noLoadRpm = (sheet.nominalVoltageV / sheet.torqueConstantNmPerA) * (30 / Math.PI);
  const stall = (sheet.torqueConstantNmPerA * sheet.nominalVoltageV) / sheet.terminalResistanceOhm;
  const series: XySeries[] = [{ label: `${id} torque-speed line (U nominal)`, xs: [0, noLoadRpm], ys: [stall, 0], style: 'line' }];
  const peak = sheet.peakCurrentA === undefined ? stall : sheet.torqueConstantNmPerA * sheet.peakCurrentA;
  series.push({ label: `${id} peak torque`, xs: [0, noLoadRpm], ys: [peak, peak], style: 'line' });
  if (sheet.nominalCurrentA !== undefined) {
    const continuous = sheet.torqueConstantNmPerA * sheet.nominalCurrentA;
    series.push({ label: `${id} continuous torque`, xs: [0, noLoadRpm], ys: [continuous, continuous], style: 'line' });
  }
  return series;
}
