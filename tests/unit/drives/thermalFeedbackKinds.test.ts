/** Thermal feedback into the pmsm, stepper and induction winding laws (DRV-V1f, spec 13.47): R(T) inside the run against the steady closed forms, off by default. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { dataOf, simulate } from './fixtures';
import { INDUCTION_SHEET, PMSM_SHEET, STEPPER_SHEET, constantProfile, machineBench } from './machineFixtures';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const FAST = { rthWindingHousingKPerW: 0.5, rthHousingAmbientKPerW: 1.5, tauWindingS: 0.2, tauMotorS: 3, maxWindingC: 155 };
const RTH = FAST.rthWindingHousingKPerW + FAST.rthHousingAmbientKPerW;
const ALPHA = 0.0039;
/** A rotor of 1e6 kg m^2 barely turns in 40 s: the motor is locked (back-EMF, slip change negligible). */
const LOCKED = 1e6;

interface Run {
  drives: Record<
    string,
    { final: { currentA: number; voltageV: number; jointTorqueNm: number; shaftSpeedRpm: number }; series: { windingC?: number[] } }
  >;
  ledger: { closureRelative: number };
}
const run = (doc: ReturnType<typeof machineBench>, extra: Record<string, unknown> = {}): Run =>
  dataOf(simulate(doc, { duration: 40, timestep: 5e-3, sampleRate: 5, detail: 'drives', energy: true, ...extra })) as unknown as Run;
/** The last winding temperature of the motor sits at 25 C + `rise` within 1e-4 of the rise (the network has converged after 40 s). */
const expectRise = (data: Run, rise: number): void => {
  expect(Math.abs(((data.drives['m']?.series.windingC?.at(-1) ?? Number.NaN) - 25) / rise - 1)).toBeLessThan(1e-4);
};
/** Steady rise x (K) of a constant-current copper loss `r25 i^2 (1 + alpha x)`: x = RTH r25 i^2 (1 + alpha x). */
const constantCurrentRise = (r25: number, current: number, alpha = ALPHA): number => {
  const k = RTH * r25 * current * current;
  return k / (1 - alpha * k);
};

describe('pmsm winding with thermal feedback', () => {
  const torque = 1.2;
  const iq = torque / (1.5 * PMSM_SHEET.polePairs * PMSM_SHEET.fluxLinkageWb);
  const bench = (alphaPerK?: number): ReturnType<typeof machineBench> =>
    machineBench(
      LOCKED,
      { kind: 'pmsm', pmsmDatasheet: { ...PMSM_SHEET, thermal: { ...FAST, ...(alphaPerK === undefined ? {} : { alphaPerK }) } } },
      [
        constantProfile('t', 'torque', 'N*m', torque, 200),
        { command: 'set_motor_drive', params: { motor: 'm', mode: 'torque', profile: 't' } },
      ],
    );

  it('a locked motor at constant torque settles at x = k / (1 - alpha k), k = Rth 1.5 R iq^2; the phase voltage is R(T) iq (closed form, 1e-3)', () => {
    const rise = constantCurrentRise(1.5 * PMSM_SHEET.phaseResistanceOhm, iq);
    expect(rise).toBeCloseTo(78.3, 1);
    const data = run(bench(), { thermalFeedback: true, duration: 100 });
    expectRise(data, rise);
    expect(Math.abs((data.drives['m']?.final.voltageV ?? 0) / (PMSM_SHEET.phaseResistanceOhm * (1 + ALPHA * rise) * iq) - 1)).toBeLessThan(
      1e-3,
    );
    expect(data.drives['m']?.final.currentA).toBeCloseTo(iq, 6);
    expect(data.ledger.closureRelative).toBeLessThan(1e-3);
  });

  it('takes alpha from the sheet when given (0.0043 1/K settles hotter) and starts at the datasheet resistance', () => {
    const rise = constantCurrentRise(1.5 * PMSM_SHEET.phaseResistanceOhm, iq, 0.0043);
    const data = run(bench(0.0043), { thermalFeedback: true, duration: 100 });
    expectRise(data, rise);
    const first = run(bench(), { thermalFeedback: true, duration: 1e-3, timestep: 1e-3, sampleRate: 1000 });
    expect(first.drives['m']?.final.voltageV).toBeCloseTo(PMSM_SHEET.phaseResistanceOhm * iq, 2);
  });

  it('is off by default: the datasheet resistance all run (omitted = false), and a sheet without thermal data is unchanged', () => {
    const cold = run(bench());
    expect(cold.drives['m']?.final.voltageV).toBeCloseTo(PMSM_SHEET.phaseResistanceOhm * iq, 3);
    expect(run(bench(), { thermalFeedback: false }).drives['m']?.final).toEqual(cold.drives['m']?.final);
    const bare = machineBench(LOCKED, { kind: 'pmsm', pmsmDatasheet: PMSM_SHEET }, [
      constantProfile('t', 'torque', 'N*m', torque, 200),
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'torque', profile: 't' } },
    ]);
    expect(run(bare, { thermalFeedback: true }).drives['m']?.final).toEqual(run(bare).drives['m']?.final);
  });
});

describe('stepper winding with thermal feedback', () => {
  const current = STEPPER_SHEET.ratedCurrentA;
  const bench = (): ReturnType<typeof machineBench> =>
    machineBench(LOCKED, { kind: 'stepper', stepperDatasheet: { ...STEPPER_SHEET, thermal: FAST } }, [
      constantProfile('p', 'position', 'deg', 0, 60),
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'position', profile: 'p' } },
    ]);

  it('the chopper holds the set current: copper 2 R(T) I^2 settles at x = k / (1 - alpha k), k = Rth 2 R I^2, and the phase voltage is R(T) I (1e-3)', () => {
    const rise = constantCurrentRise(2 * STEPPER_SHEET.phaseResistanceOhm, current);
    expect(rise).toBeCloseTo(26.5, 1);
    const data = run(bench(), { thermalFeedback: true, duration: 100 });
    expectRise(data, rise);
    expect(data.drives['m']?.final.currentA).toBe(current);
    expect(
      Math.abs((data.drives['m']?.final.voltageV ?? 0) / (STEPPER_SHEET.phaseResistanceOhm * (1 + ALPHA * rise) * current) - 1),
    ).toBeLessThan(1e-3);
    expect(data.ledger.closureRelative).toBeLessThan(1e-3);
  });

  it('is off by default: voltage = R I at the datasheet resistance, identical with the flag omitted or false', () => {
    const cold = run(bench());
    expect(cold.drives['m']?.final.voltageV).toBeCloseTo(STEPPER_SHEET.phaseResistanceOhm * current, 6);
    expect(run(bench(), { thermalFeedback: false }).drives['m']?.final).toEqual(cold.drives['m']?.final);
  });
});

describe('induction winding with thermal feedback', () => {
  const [volts, frequency] = [30, 50];
  const { statorResistanceOhm: r1, rotorResistanceOhm: r2 } = INDUCTION_SHEET;
  const x = INDUCTION_SHEET.statorLeakageReactanceOhm + INDUCTION_SHEET.rotorLeakageReactanceOhm;
  const thermal = { rthWindingHousingKPerW: 0.02, rthHousingAmbientKPerW: 0.03, tauWindingS: 0.2, tauMotorS: 3, maxWindingC: 155 };
  const bench = (): ReturnType<typeof machineBench> =>
    machineBench(LOCKED, { kind: 'induction', inductionDatasheet: { ...INDUCTION_SHEET, thermal } }, [
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts, frequencyHz: frequency } },
    ]);
  /** Locked rotor (slip 1): I2 = V / sqrt(((R1 + R2) f)^2 + X^2), heat 3 f (R1 + R2) I2^2, f = 1 + alpha x; fixed point x = Rth P. */
  const hot = (): { rise: number; current2: number } => {
    let rise = 0;
    for (let k = 0; k < 200; k++) {
      const f = 1 + ALPHA * rise;
      const i2sq = (volts * volts) / (((r1 + r2) * f) ** 2 + x * x);
      rise = 0.05 * 3 * f * (r1 + r2) * i2sq;
    }
    return { rise, current2: Math.sqrt((volts * volts) / (((r1 + r2) * (1 + ALPHA * rise)) ** 2 + x * x)) };
  };

  it('a locked rotor settles where Rth 3 f (R1 + R2) I2^2 = x and the load current has fallen to V / sqrt(((R1 + R2) f)^2 + X^2) (1e-3)', () => {
    const expected = hot();
    const cold = run(bench());
    const data = run(bench(), { thermalFeedback: true });
    expect(expected.rise).toBeGreaterThan(5);
    expectRise(data, expected.rise);
    expect(Math.abs((data.drives['m']?.final.currentA ?? 0) / expected.current2 - 1)).toBeLessThan(1e-3);
    expect(data.drives['m']?.final.currentA).toBeLessThan(cold.drives['m']?.final.currentA ?? 0);
    expect(data.ledger.closureRelative).toBeLessThan(1e-3);
  });

  it('is off by default: the cold load current V / sqrt((R1 + R2)^2 + X^2), identical with the flag omitted or false', () => {
    const cold = run(bench());
    expect(cold.drives['m']?.final.currentA).toBeCloseTo(volts / Math.hypot(r1 + r2, x), 3);
    expect(run(bench(), { thermalFeedback: false }).drives['m']?.final).toEqual(cold.drives['m']?.final);
  });

  it('with alpha ~0 (1e-9) the in-run winding temperature equals the post-run series (one heat source: 3 (R1 + R2) I2^2)', () => {
    const doc = machineBench(
      LOCKED,
      { kind: 'induction', inductionDatasheet: { ...INDUCTION_SHEET, thermal: { ...thermal, alphaPerK: 1e-9 } } },
      [{ command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts, frequencyHz: frequency } }],
    );
    const on = run(doc, { thermalFeedback: true, sampleRate: 100 }).drives['m']?.series.windingC ?? [];
    const off = run(doc, { sampleRate: 100 }).drives['m']?.series.windingC ?? [];
    expect(on.length).toBeGreaterThan(5);
    expect(Math.max(...on.map((value, k) => Math.abs(value - (off[k] ?? Number.NaN))))).toBeLessThan(0.01 * Math.max(...on));
    expect(Math.max(...on)).toBeGreaterThan(30);
  });
});

describe('stepper roll-off under the chopper', () => {
  it('the speed roll-off does not depend on R: a hot stepper at 10 rad/s runs at the same torque and speed as a cold one (hot <= cold)', () => {
    const doc = machineBench(1e-5, { kind: 'stepper', stepperDatasheet: { ...STEPPER_SHEET, dampingNmsPerRad: 0.02, thermal: FAST } }, [
      constantProfile('w', 'velocity', 'rad/s', 10, 60),
      { command: 'set_motor_drive', params: { motor: 'm', mode: 'velocity', profile: 'w' } },
    ]);
    const hot = run(doc, { thermalFeedback: true, duration: 20, timestep: 1e-3 });
    const cold = run(doc, { duration: 20, timestep: 1e-3 });
    expect(Math.max(...(hot.drives['m']?.series.windingC ?? []))).toBeGreaterThan(40);
    expect(Math.abs(hot.drives['m']?.final.jointTorqueNm ?? Number.NaN)).toBeLessThanOrEqual(
      Math.abs(cold.drives['m']?.final.jointTorqueNm ?? 0) * (1 + 1e-9),
    );
    expect(hot.drives['m']?.final.shaftSpeedRpm).toBeCloseTo(cold.drives['m']?.final.shaftSpeedRpm ?? Number.NaN, 9);
  });
});
