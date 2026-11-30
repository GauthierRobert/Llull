import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { DatasheetMotor, MotorDrive } from '@core/model/drives';
import { buildDriveParams, formOfDrive } from '@ui/panels/drives/driveForms';
import { constantProfile, INDUCTION_SHEET, machineBench, PMSM_SHEET, STEPPER_SHEET } from '../unit/drives/machineFixtures';

const DC = { nominalVoltageV: 24, terminalResistanceOhm: 2, torqueConstantNmPerA: 0.05, rotorInertiaKgM2: 1e-5 };

const MOTORS: Readonly<Record<DatasheetMotor['kind'], Record<string, unknown>>> = {
  dc: { kind: 'dc', datasheet: DC },
  pmsm: { kind: 'pmsm', pmsmDatasheet: PMSM_SHEET },
  stepper: { kind: 'stepper', stepperDatasheet: STEPPER_SHEET },
  induction: { kind: 'induction', inductionDatasheet: INDUCTION_SHEET },
};

const PROFILES = [
  constantProfile('volts', 'voltage', 'V', 12, 1),
  constantProfile('tq', 'torque', 'N*m', 0.1, 1),
  constantProfile('spin', 'velocity', 'rpm', 100, 1),
  constantProfile('pos', 'position', 'deg', 10, 1),
  constantProfile('vf', 'frequency', 'Hz', 40, 1),
];

const CASES: readonly [DatasheetMotor['kind'], Record<string, unknown>][] = [
  ['dc', { mode: 'voltage', volts: 12, currentLimitA: 5 }],
  ['dc', { mode: 'voltage', profile: 'volts' }],
  ['dc', { mode: 'torque', profile: 'tq' }],
  ['dc', { mode: 'velocity', profile: 'spin', sampleHz: 1000, gains: { kp: 0.01, ki: 0.1 } }],
  ['dc', { mode: 'velocity', profile: 'spin', sampleHz: 1000, tune: { bandwidthHz: 5, dampingRatio: 0.8 }, feedforward: true }],
  ['dc', { mode: 'position', profile: 'pos', sampleHz: 1000, gains: { kp: 0.01, ki: 0.1, kpPosition: 5 } }],
  ['dc', { mode: 'prescribed', profile: 'pos', effortLimit: 2, target: 'j' }],
  ['pmsm', { mode: 'torque', profile: 'tq', currentLimitA: 10 }],
  ['pmsm', { mode: 'velocity', profile: 'spin', sampleHz: 1000, gains: { kp: 0.001 } }],
  ['stepper', { mode: 'position', profile: 'pos', stepDivision: 4 }],
  ['stepper', { mode: 'velocity', profile: 'spin', currentLimitA: 1 }],
  ['induction', { mode: 'voltage', volts: 230, frequencyHz: 50 }],
  ['induction', { mode: 'frequency', profile: 'vf' }],
];

describe('re-editing a stored drive: the form built from it is accepted by set_motor_drive', () => {
  it.each(CASES)('%s %j', (kind, params) => {
    const doc = machineBench(1e-3, MOTORS[kind], PROFILES);
    const first = execute(doc, 'set_motor_drive', { motor: 'm', ...params });
    expect(first.affected, first.summary).toEqual(['m']);
    const stored: MotorDrive | undefined = first.document.dynamics?.drives?.['m'];
    if (stored === undefined) throw new Error('no drive');
    const built = buildDriveParams('m', kind, formOfDrive(stored));
    if ('error' in built) throw new Error(built.error);
    const again = execute(first.document, 'set_motor_drive', built.params);
    expect(again.affected, again.summary).toEqual(['m']);
    expect(again.document.dynamics?.drives?.['m']).toEqual(stored);
  });
});
