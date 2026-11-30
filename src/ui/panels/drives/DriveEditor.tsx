// Drive block of a datasheet motor (dc, pmsm, stepper, induction): the mode the kind takes, the profile it follows, the supply, the limits and
// the controller. Sends `set_motor_drive`; what a kind does not use is not offered, and the command refuses anything else with its own reason.

import React, { useState } from 'react';
import { DRIVE_MODES_BY_KIND, type DatasheetMotor, type DriveMode, type MotorDrive } from '@core/model/drives';
import type { MotionProfile } from '@core/model/drives';
import { FormError, StatusLine } from '@ui/panels/PanelParts';
import { LabeledInput } from '@ui/panels/LabeledInput';
import { LabeledSelect } from '@ui/panels/LabeledSelect';
import {
  buildDriveParams,
  EMPTY_DRIVE_FORM,
  formOfDrive,
  isClosedLoop,
  profilesForMode,
  takesBusVoltage,
  takesCurrentLimit,
  takesPrescribedFields,
  type DriveForm,
} from './driveForms';
import { useCommandForm } from './useCommandForm';

const MODE_LABEL: Readonly<Record<DriveMode, string>> = {
  voltage: 'Voltage',
  torque: 'Torque profile',
  velocity: 'Velocity loop',
  position: 'Position loop',
  prescribed: 'Prescribed motion',
  frequency: 'V/f supply (frequency profile)',
};

type TextKey = Exclude<keyof DriveForm, 'mode' | 'voltageSource' | 'control' | 'feedforward'>;

interface Props {
  readonly motorId: string;
  readonly kind: DatasheetMotor['kind'];
  readonly drive: MotorDrive | undefined;
  readonly profiles: Readonly<Record<string, MotionProfile>> | undefined;
  /** Modes offered; default every mode of the kind. */
  readonly modes?: readonly DriveMode[];
}

export function DriveEditor({ motorId, kind, drive, profiles, modes }: Props): React.ReactElement {
  const offered = modes ?? DRIVE_MODES_BY_KIND[kind];
  const initial =
    drive !== undefined && offered.includes(drive.mode) ? formOfDrive(drive) : { ...EMPTY_DRIVE_FORM, mode: offered[0] ?? 'voltage' };
  const [form, setForm] = useState<DriveForm>(initial);
  const { error, status, submit } = useCommandForm();
  const set = <K extends keyof DriveForm>(key: K, value: DriveForm[K]): void => setForm((previous) => ({ ...previous, [key]: value }));
  const id = (field: string): string => `drive-${field}-${motorId}`;
  const { mode } = form;
  const profileIds = profilesForMode(mode, profiles);
  const field = (key: TextKey, label: string): React.ReactElement => (
    <LabeledInput
      label={label}
      type="number"
      value={form[key]}
      onChange={(value) => setForm((previous) => ({ ...previous, [key]: value }))}
      testId={id(key)}
    />
  );
  const needsProfile = mode !== 'voltage' || form.voltageSource === 'profile';
  const closedLoop = isClosedLoop(kind, mode);
  return (
    <div className="drive-editor" data-testid={id('editor')}>
      <LabeledSelect
        label="Drive mode"
        value={mode}
        options={offered.map((m) => [m, MODE_LABEL[m]] as const)}
        testId={id('mode')}
        onChange={(value) => setForm({ ...form, mode: value as DriveMode, profile: '' })}
      />
      {mode === 'voltage' && (
        <LabeledSelect
          label="Voltage from"
          value={form.voltageSource}
          options={[
            ['constant', 'Constant'],
            ['profile', 'Voltage profile'],
          ]}
          testId={id('source')}
          onChange={(value) => setForm({ ...form, voltageSource: value === 'profile' ? 'profile' : 'constant', profile: '' })}
        />
      )}
      {mode === 'voltage' &&
        form.voltageSource === 'constant' &&
        field('volts', kind === 'induction' ? 'Phase voltage (V RMS)' : 'Voltage (V)')}
      {mode === 'voltage' && kind === 'induction' && field('frequencyHz', 'Supply frequency (Hz)')}
      {needsProfile && (
        <LabeledSelect
          label="Profile"
          value={form.profile}
          options={profileIds.map((p) => [p, p] as const)}
          blankLabel={profileIds.length === 0 ? 'No matching profile: create one below' : 'Pick a profile…'}
          testId={id('profile')}
          onChange={(value) => set('profile', value)}
        />
      )}
      {kind === 'stepper' && field('stepDivision', 'Steps per full step (1 full, 2 half, n micro)')}
      {takesCurrentLimit(kind) && field('currentLimitA', 'Current limit (A, blank = datasheet)')}
      {takesBusVoltage(kind) && field('busVoltageV', 'Bus voltage (V, blank = datasheet)')}
      {closedLoop && field('sampleHz', 'Controller sample rate (Hz)')}
      {closedLoop && (
        <LabeledSelect
          label="Controller"
          value={form.control}
          options={[
            ['tune', 'Tune from bandwidth'],
            ['gains', 'Explicit gains'],
          ]}
          testId={id('control')}
          onChange={(value) => set('control', value === 'gains' ? 'gains' : 'tune')}
        />
      )}
      {closedLoop && form.control === 'tune' && field('bandwidthHz', 'Bandwidth (Hz)')}
      {closedLoop && form.control === 'tune' && field('dampingRatio', 'Damping ratio')}
      {closedLoop && form.control === 'gains' && field('kp', 'kp (N·m per rad/s)')}
      {closedLoop && form.control === 'gains' && field('ki', 'ki (N·m per rad)')}
      {closedLoop && form.control === 'gains' && mode === 'position' && field('kpPosition', 'kp position (rad/s per rad)')}
      {takesPrescribedFields(kind, mode) && field('effortLimit', 'Effort limit (N·m, blank = motor peak)')}
      {takesPrescribedFields(kind, mode) && (
        <LabeledInput
          label="Follows joint (blank = motor joint)"
          type="text"
          value={form.target}
          onChange={(v) => set('target', v)}
          testId={id('target')}
        />
      )}
      {(closedLoop || takesPrescribedFields(kind, mode)) && (
        <label className="field field--check">
          <input
            type="checkbox"
            checked={form.feedforward}
            onChange={(e) => set('feedforward', e.target.checked)}
            data-testid={id('feedforward')}
          />
          <span className="field__label">Feedforward of the profile acceleration</span>
        </label>
      )}
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        onClick={() => submit('set_motor_drive', buildDriveParams(motorId, kind, form))}
        data-testid={id('apply')}
      >
        Set drive
      </button>
      <FormError text={error} />
      <StatusLine text={status} testId={id('status')} />
    </div>
  );
}
