import { describe, expect, it } from 'vitest';
import {
  buildDcMotorParams,
  buildDriveParams,
  buildProfileParams,
  EMPTY_DC_FORM,
  EMPTY_DRIVE_FORM,
  EMPTY_PROFILE_FORM,
  profilesForMode,
  type DriveForm,
} from '@ui/panels/drives/driveForms';
import { readDriveRuns, readSizing, readTruth, torqueSpeedLines } from '@ui/panels/drives/driveData';
import { driveRunFixture } from '../helpers/driveFixtures';

const form = (patch: Partial<DriveForm>): DriveForm => ({ ...EMPTY_DRIVE_FORM, ...patch });

describe('buildDriveParams: only what the kind uses', () => {
  it('pmsm torque: profile + current limit, no voltage', () => {
    expect(buildDriveParams('m', 'pmsm', form({ mode: 'torque', profile: 'tq', currentLimitA: '12', busVoltageV: '24' }))).toEqual({
      params: { motor: 'm', mode: 'torque', profile: 'tq', currentLimitA: 12, busVoltageV: 24 },
    });
  });
  it('stepper: step division and current limit, never a bus voltage', () => {
    expect(buildDriveParams('m', 'stepper', form({ mode: 'position', profile: 'p', stepDivision: '8', busVoltageV: '24' }))).toEqual({
      params: { motor: 'm', mode: 'position', profile: 'p', stepDivision: 8 },
    });
  });
  it('induction voltage needs the supply frequency; V/f mode follows a profile only', () => {
    expect(buildDriveParams('m', 'induction', form({ mode: 'voltage', volts: '230' }))).toEqual({
      error: 'Enter the supply frequency (Hz).',
    });
    expect(buildDriveParams('m', 'induction', form({ mode: 'voltage', volts: '230', frequencyHz: '50', currentLimitA: '5' }))).toEqual({
      params: { motor: 'm', mode: 'voltage', volts: 230, frequencyHz: 50 },
    });
    expect(buildDriveParams('m', 'induction', form({ mode: 'frequency', profile: 'vf' }))).toEqual({
      params: { motor: 'm', mode: 'frequency', profile: 'vf' },
    });
  });
  it('dc velocity loop: tuning or explicit gains, sample rate required', () => {
    const base = form({ mode: 'velocity', profile: 'spin', sampleHz: '1000' });
    expect(buildDriveParams('m', 'dc', { ...base, control: 'tune', bandwidthHz: '20' })).toEqual({
      params: { motor: 'm', mode: 'velocity', profile: 'spin', sampleHz: 1000, tune: { bandwidthHz: 20, dampingRatio: 0.7 } },
    });
    expect(buildDriveParams('m', 'dc', { ...base, control: 'gains', kp: '0.5', ki: '2', feedforward: true })).toEqual({
      params: { motor: 'm', mode: 'velocity', profile: 'spin', sampleHz: 1000, gains: { kp: 0.5, ki: 2 }, feedforward: true },
    });
    expect(buildDriveParams('m', 'dc', { ...base, sampleHz: '' })).toEqual({ error: 'Enter the controller sample rate (Hz).' });
  });
  it('sends kpPosition only in position mode, the target for the loops and prescribed, feedforward only for the loops', () => {
    const loop = form({
      mode: 'velocity',
      profile: 'spin',
      sampleHz: '1000',
      control: 'gains',
      kp: '1',
      kpPosition: '3',
      target: 'j2',
      feedforward: true,
    });
    expect(buildDriveParams('m', 'dc', loop)).toEqual({
      params: { motor: 'm', mode: 'velocity', profile: 'spin', sampleHz: 1000, gains: { kp: 1 }, target: 'j2', feedforward: true },
    });
    expect(buildDriveParams('m', 'dc', { ...loop, mode: 'position' })).toMatchObject({ params: { gains: { kp: 1, kpPosition: 3 } } });
    expect(buildDriveParams('m', 'dc', form({ mode: 'prescribed', profile: 'p', target: 'j2', feedforward: true }))).toEqual({
      params: { motor: 'm', mode: 'prescribed', profile: 'p', target: 'j2' },
    });
  });
  it('names a missing profile or a non-numeric field and sends nothing', () => {
    expect(buildDriveParams('m', 'pmsm', form({ mode: 'torque' }))).toEqual({ error: 'Pick the torque profile the torque mode follows.' });
    expect(buildDriveParams('m', 'dc', form({ volts: 'x' }))).toEqual({ error: 'Enter the terminal voltage (V).' });
    expect(buildDriveParams('m', 'pmsm', form({ mode: 'torque', profile: 'tq', currentLimitA: 'abc' }))).toEqual({
      error: 'The current limit is not a number.',
    });
  });
  it('profilesForMode filters by quantity', () => {
    const profiles = {
      a: { id: 'a', quantity: 'torque', unit: 'N*m', segments: [] },
      b: { id: 'b', quantity: 'position', unit: 'deg', segments: [] },
      c: { id: 'c', quantity: 'velocity', unit: 'rpm', segments: [] },
    } as const;
    expect(profilesForMode('torque', profiles)).toEqual(['a']);
    expect(profilesForMode('prescribed', profiles)).toEqual(['b', 'c']);
    expect(profilesForMode('frequency', undefined)).toEqual([]);
  });
});

describe('buildDcMotorParams / buildProfileParams', () => {
  it('builds add_motor kind dc with the source and an optional gearhead', () => {
    const filled = {
      ...EMPTY_DC_FORM,
      joint: 'j1',
      nominalVoltageV: '48',
      terminalResistanceOhm: '1.13',
      torqueConstantNmPerA: '0.0603',
      rotorInertiaKgM2: '1.37e-5',
      noLoadCurrentA: '0.07',
      gearRatio: '10',
      gearEfficiency: '0.9',
      sourceName: 'catalogue p.5',
      sourceGrade: 'A' as const,
    };
    expect(buildDcMotorParams(filled)).toEqual({
      params: {
        joint: 'j1',
        kind: 'dc',
        datasheet: {
          nominalVoltageV: 48,
          terminalResistanceOhm: 1.13,
          torqueConstantNmPerA: 0.0603,
          rotorInertiaKgM2: 1.37e-5,
          noLoadCurrentA: 0.07,
        },
        source: { name: 'catalogue p.5', grade: 'A' },
        gearhead: { ratio: 10, efficiency: 0.9 },
      },
    });
    expect(buildDcMotorParams({ ...filled, sourceName: ' ' })).toEqual({ error: 'Name where the datasheet numbers come from.' });
    expect(buildDcMotorParams({ ...filled, joint: '' })).toEqual({ error: 'Pick the joint the motor drives.' });
    expect(buildDcMotorParams({ ...filled, rotorInertiaKgM2: '' })).toEqual({ error: 'Enter the rotor inertia (kg*m^2).' });
    expect(buildDcMotorParams({ ...filled, gearEfficiency: '' })).toEqual({
      error: 'Enter the gearhead efficiency (0..1) with its ratio.',
    });
    expect(buildDcMotorParams({ ...filled, rthWindingHousingKPerW: '1' })).toMatchObject({ error: expect.stringContaining('all five') });
    expect(buildDcMotorParams({ ...filled, gearRatio: '', gearEfficiency: '0.9' })).toEqual({
      error: 'A gearhead efficiency needs the ratio.',
    });
  });
  it('builds add_motion_profile segments in order', () => {
    const built = buildProfileParams({
      ...EMPTY_PROFILE_FORM,
      quantity: 'position',
      unit: 'deg',
      repeat: '3',
      segments: [
        { kind: 'move', law: 'cycloidal', to: '90', duration: '1', vmax: '', amax: '' },
        { kind: 'dwell', law: 'cycloidal', to: '', duration: '0.5', vmax: '', amax: '' },
      ],
    });
    expect(built).toEqual({
      params: {
        quantity: 'position',
        unit: 'deg',
        repeat: 3,
        segments: [
          { kind: 'move', law: 'cycloidal', to: 90, duration: 1 },
          { kind: 'dwell', duration: 0.5 },
        ],
      },
    });
    expect(buildProfileParams(EMPTY_PROFILE_FORM)).toEqual({ error: 'Enter Segment 1 target value.' });
  });
});

describe('result readers', () => {
  it('reads data.drives, series and limits; a malformed or absent result reads as null', () => {
    const runs = readDriveRuns(driveRunFixture());
    expect(runs).toHaveLength(1);
    expect(runs?.[0]).toMatchObject({ id: 'm1', mode: 'voltage', gearRatio: 10, verified: true, sourceGrade: 'A' });
    expect(runs?.[0]?.series?.windingC).toHaveLength(4);
    expect(runs?.[0]?.limits?.continuousTorqueNm).toBe(0.8);
    expect(readDriveRuns({ drives: { m1: { joint: 'j' } } })).toBeNull();
    const nan = driveRunFixture() as { drives: { m1: { series: { currentA: number[] } } } };
    nan.drives.m1.series.currentA = [0, Number.NaN, 1, 2];
    expect(readDriveRuns(nan)?.[0]?.series).toBeNull();
    expect(readDriveRuns(undefined)).toBeNull();
  });
  it('torque-speed lines are shaft magnitudes plus the envelope lines it is given', () => {
    const run = readDriveRuns(driveRunFixture())?.[0];
    if (run === undefined) throw new Error('fixture');
    const [points, limit] = torqueSpeedLines(run, [{ label: 'm envelope', xs: [0, 1], ys: [2, 0], style: 'line' }]);
    expect(points?.xs).toEqual([0, 1000, 2000, 3000]);
    expect(points?.ys).toEqual([0, 0.06, 0.05, 0.04]);
    expect(limit).toMatchObject({ label: 'm envelope (datasheet limits)', ys: [2, 0], style: 'line' });
  });
  it('reads the truth envelope worst-first and the sizing verdict', () => {
    const truth = readTruth({
      verdict: 'not_trusted',
      verdictScope: 'all outputs',
      items: [
        { code: 'A_WARN', status: 'warn', remediation: 'fix a' },
        { code: 'B_PASS', status: 'pass', remediation: '' },
        { code: 'C_FAIL', status: 'fail', remediation: 'fix c', note: 'why' },
      ],
      provenance: [{ id: 'm1', grade: 'C' }],
    });
    expect(truth?.counts).toMatchObject({ fail: 1, warn: 1, pass: 1 });
    expect(truth?.open.map((i) => i.code)).toEqual(['C_FAIL', 'A_WARN']);
    expect(truth?.weakest).toEqual({ id: 'm1', grade: 'C' });
    expect(readTruth({ verdict: 'maybe', items: [] })).toBeNull();
    expect(
      readSizing({
        motor: 'm1',
        verdict: 'marginal',
        margins: { rms_current: 0.1 },
        limiting: { factor: 'rms_current', margin: 0.1 },
        findings: [],
      }),
    ).toMatchObject({ verdict: 'marginal', limiting: { factor: 'rms_current', margin: 0.1 } });
    expect(readSizing({ verdict: 'ok' })).toBeNull();
  });
});
