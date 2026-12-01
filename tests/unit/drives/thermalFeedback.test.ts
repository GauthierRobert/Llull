/** Thermal feedback into the dc winding law (DRV-V1e, spec 13.43): R(T) inside the run against the steady closed form, off by default. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { IDEAL_SHEET, dataOf, inertiaBench, simulate } from './fixtures';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const THERMAL = { rthWindingHousingKPerW: 0.5, rthHousingAmbientKPerW: 1.5, tauWindingS: 0.2, tauMotorS: 3, maxWindingC: 155 };
const [volts, resistance, alpha] = [3, IDEAL_SHEET.terminalResistanceOhm, 0.0039];
/** A rotor of 1e6 kg·m² barely turns in 40 s: the motor is locked, the back-EMF negligible. */
const locked = (thermal: object | null = THERMAL): ReturnType<typeof inertiaBench> =>
  inertiaBench(1e6, { sheet: { ...IDEAL_SHEET, ...(thermal === null ? {} : { thermal }) } }, [
    { command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts } },
  ]);
const run = (doc: ReturnType<typeof locked>, extra: Record<string, unknown> = {}): ReturnType<typeof dataOf> =>
  dataOf(simulate(doc, { duration: 40, timestep: 5e-3, sampleRate: 5, detail: 'drives', energy: true, ...extra }));

describe('dc winding with thermal feedback', () => {
  /** Steady rise x (K): V² / (R25 (1 + alpha x)) = x / R_th with R_th the two thermal resistances in series. */
  const rth = THERMAL.rthWindingHousingKPerW + THERMAL.rthHousingAmbientKPerW;
  const a = resistance * alpha;
  const rise = (-resistance + Math.sqrt(resistance * resistance + 4 * a * rth * volts * volts)) / (2 * a);

  it('the final current is V / R(T) at the steady winding temperature of the network (closed form, 1e-3)', () => {
    const data = run(locked(), { thermalFeedback: true });
    const expected = volts / (resistance * (1 + alpha * rise));
    expect(data.drives['m']?.final.currentA).toBeCloseTo(expected, 3);
    expect(Math.abs((data.drives['m']?.final.currentA ?? 0) / expected - 1)).toBeLessThan(1e-3);
    const windingC = (data.drives['m']?.series as { windingC?: number[] } | undefined)?.windingC;
    expect(windingC?.at(-1)).toBeCloseTo(25 + rise, 1);
    expect(data.ledger.closureRelative).toBeLessThan(1e-3);
  });

  it('starts at the datasheet resistance (ambient 25 C) and the hot current is lower than the cold one by 1 / (1 + alpha rise)', () => {
    const first = run(locked(), { thermalFeedback: true, duration: 1, sampleRate: 200 });
    expect(first.drives['m']?.peak.currentA).toBeCloseTo(volts / resistance, 5);
    const hot = run(locked(), { thermalFeedback: true });
    expect((hot.drives['m']?.final.currentA ?? 0) / (volts / resistance)).toBeCloseTo(1 / (1 + alpha * rise), 3);
  });

  it('is off by default: the datasheet resistance all run, and a motor without a thermal sheet is unchanged', () => {
    const cold = run(locked());
    expect(cold.drives['m']?.final.currentA).toBeCloseTo(volts / resistance, 5);
    expect(cold.drives['m']?.final.currentA).toBe(run(locked(), { thermalFeedback: false }).drives['m']?.final.currentA);
    const bare = run(locked(null), { thermalFeedback: true });
    expect(bare.drives['m']?.final.currentA).toBeCloseTo(volts / resistance, 5);
  });

  it('a hotter ambient starts hotter: the first current is V / R(ambient)', () => {
    const data = run(locked(), { thermalFeedback: true, ambientC: 85, duration: 1, sampleRate: 200 });
    expect(data.drives['m']?.peak.currentA).toBeCloseTo(volts / (resistance * (1 + alpha * 60)), 5);
  });
});
