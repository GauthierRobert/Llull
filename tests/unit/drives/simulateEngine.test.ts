/** simulate_motion engine selection (DRV-V1f, spec 13.47): the reference engine runs the same drive document, and is refused by name when absent. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getReferencePhysicsEngine, setPhysicsEngine, setReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { MAXON_SHEET, dataOf, inertiaBench, seriesOf } from './fixtures';

const before = getReferencePhysicsEngine();
beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
  setReferencePhysicsEngine(createReferencePhysics());
});
afterAll(() => {
  setPhysicsEngine(null);
  setReferencePhysicsEngine(before);
});

const bench = (): ReturnType<typeof inertiaBench> =>
  inertiaBench(1.37e-3, { sheet: MAXON_SHEET }, [{ command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts: 6 } }]);
const params = { duration: 0.5, timestep: 1e-3, sampleRate: 200, detail: 'drives', energy: true };

describe('simulate_motion engine', () => {
  it('"reference" runs the same drive document on the reference engine and matches the default engine (data.engine names each)', () => {
    const doc = bench();
    const frozen = JSON.stringify(doc);
    const viaDefault = execute(doc, 'simulate_motion', params);
    const viaReference = execute(doc, 'simulate_motion', { ...params, engine: 'reference' });
    expect(JSON.stringify(doc)).toBe(frozen);
    expect(dataOf(viaDefault).engine).not.toContain('reference');
    expect(dataOf(viaReference).engine).toContain('reference');
    const [a, b] = [seriesOf(viaDefault, 'jointVelocity', 'j'), seriesOf(viaReference, 'jointVelocity', 'j')];
    expect(b.length).toBe(a.length);
    const speed = Math.max(...a.map(Math.abs));
    expect(Math.max(...a.map((v, k) => Math.abs(v - (b[k] ?? Number.NaN))))).toBeLessThan(1e-6 * speed);
    const [pa, pb] = [seriesOf(viaDefault, 'jointPosition', 'j'), seriesOf(viaReference, 'jointPosition', 'j')];
    expect(Math.max(...pa.map((v, k) => Math.abs(v - (pb[k] ?? Number.NaN))))).toBeLessThan(1e-6);
    expect(dataOf(viaReference).ledger.closure).toBe('pass');
    expect(dataOf(viaReference).ledger.entries.map((e) => e.kind)).toEqual(dataOf(viaDefault).ledger.entries.map((e) => e.kind));
    for (const result of [viaDefault, viaReference])
      expect(dataOf(result).warnings.some((w) => w.startsWith('DRV_REFERENCE_NO_LEDGER'))).toBe(false);
    expect(dataOf(viaReference).drives['m'].final.currentA).toBeCloseTo(dataOf(viaDefault).drives['m'].final.currentA, 6);
  });

  it('is refused as DRV_NO_REFERENCE_ENGINE, document unchanged and nothing run, when the host has no reference engine', () => {
    const doc = bench();
    setReferencePhysicsEngine(null);
    try {
      const refused = execute(doc, 'simulate_motion', { ...params, engine: 'reference' });
      expect(refused.error?.code).toBe('DRV_NO_REFERENCE_ENGINE');
      expect(refused.document).toBe(doc);
      expect(refused.affected).toEqual([]);
      expect(refused.data).toBeUndefined();
      expect(execute(doc, 'simulate_motion', { ...params, engine: 'default' }).error).toBeUndefined();
    } finally {
      setReferencePhysicsEngine(createReferencePhysics());
    }
  });
});
