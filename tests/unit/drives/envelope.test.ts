import { describe, expect, it } from 'vitest';
import { torqueSpeedEnvelope } from '@dynamics/index';
import type { DatasheetMotor } from '@core/model/drives';
import { INDUCTION_SHEET, machineBench, PMSM_SHEET, STEPPER_SHEET } from './machineFixtures';

const DC = {
  nominalVoltageV: 24,
  terminalResistanceOhm: 2,
  torqueConstantNmPerA: 0.05,
  rotorInertiaKgM2: 1e-5,
  nominalCurrentA: 3,
  peakCurrentA: 6,
};

const motorOf = (fields: Record<string, unknown>): DatasheetMotor => {
  const motor = machineBench(1e-3, fields).dynamics?.motors['m'];
  if (motor === undefined || !('datasheet' in motor)) throw new Error('motor');
  return motor as DatasheetMotor;
};

describe('torqueSpeedEnvelope', () => {
  it('dc: the nominal-voltage line from stall to no-load speed, then peak and continuous torque', () => {
    const lines = torqueSpeedEnvelope(motorOf({ kind: 'dc', datasheet: DC }));
    expect(lines.map((line) => line.label)).toEqual(['m torque-speed line (U nominal)', 'm peak torque', 'm continuous torque']);
    expect(lines[0]?.ys).toEqual([0.05 * 12, 0]);
    expect(lines[0]?.xs[1]).toBeCloseTo((24 / 0.05) * (30 / Math.PI), 6);
    expect(lines[1]?.ys[0]).toBeCloseTo(0.3, 12);
    expect(lines[2]?.ys[0]).toBeCloseTo(0.15, 12);
  });
  it('dc without a peak current: peak torque is the stall torque', () => {
    const { peakCurrentA: _peak, ...noPeak } = DC;
    const lines = torqueSpeedEnvelope(motorOf({ kind: 'dc', datasheet: noPeak }));
    expect(lines[1]?.ys[0]).toBeCloseTo(lines[0]?.ys[0] ?? NaN, 12);
  });
  it('pmsm / stepper / induction: one curve of their own that is not flat', () => {
    const pmsm = torqueSpeedEnvelope(motorOf({ kind: 'pmsm', pmsmDatasheet: PMSM_SHEET }));
    const stepper = torqueSpeedEnvelope(motorOf({ kind: 'stepper', stepperDatasheet: STEPPER_SHEET }));
    const induction = torqueSpeedEnvelope(motorOf({ kind: 'induction', inductionDatasheet: INDUCTION_SHEET }));
    for (const lines of [pmsm, stepper, induction]) {
      expect(lines).toHaveLength(1);
      expect(lines[0]?.style).toBe('line');
      expect(new Set(lines[0]?.ys).size).toBeGreaterThan(2);
    }
    expect(pmsm[0]?.ys[0]).toBeGreaterThan(pmsm[0]?.ys.at(-1) ?? 0);
  });
});
