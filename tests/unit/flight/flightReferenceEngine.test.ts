/** run_flight on the reference engine (a free body, rotor and drag loads, the controller in the loop) against MuJoCo. */
import { afterAll, describe, expect, it } from 'vitest';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import type { FlightMetrics } from '@dynamics/flight/flightMetrics';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { flightData, quadDrone, step } from './flightFixture';

afterAll(() => setPhysicsEngine(null));

interface Series {
  times: number[];
  positionM: number[][];
  attitudeDeg?: number[][];
}
type Run = FlightMetrics & { series: Series };

function drone(): CadDocument {
  let doc = step(quadDrone(), 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc;
  doc = step(doc, 'set_body_drag', { body: 'frame', cdaM2: [0.02, 0.02, 0.05] }).doc;
  return step(doc, 'define_flight_scenario', {
    body: 'frame',
    controller: 'fc',
    id: 's',
    durationS: 4,
    initialVelocity: [0.3, 0, -0.2],
    initialAngularVelocity: [0.3, -0.2, 0.1],
    setpoints: [{ t: 0 }, { t: 1, position: [1, 0.5, 1], yawDeg: 30 }],
    wind: { gusts: [{ startS: 2, durationS: 1, peak: [3, 0, 0] }] },
  }).doc;
}

const fly = (doc: CadDocument): Run => flightData(doc, 'run_flight', { scenario: 's', detail: 'series' }) as unknown as Run;

describe('run_flight on the reference engine', () => {
  it('flies the closed-loop quad with a gust and agrees with MuJoCo on the whole trajectory', async () => {
    const doc = drone();
    setPhysicsEngine(await createMujocoPhysics());
    const mujoco = fly(doc);
    setPhysicsEngine(createReferencePhysics());
    const reference = fly(doc);
    expect(reference.engine).toContain('reference engine');
    expect(reference.samples).toBe(mujoco.samples);
    let worst = 0;
    reference.series.positionM.forEach((p, k) => {
      const other = mujoco.series.positionM[k] ?? [Number.NaN];
      worst = Math.max(worst, Math.hypot(...p.map((value, i) => value - (other[i] ?? Number.NaN))));
    });
    expect(worst).toBeLessThan(3e-4);
    expect(Math.abs(reference.attitude.maxTiltDeg - mujoco.attitude.maxTiltDeg)).toBeLessThan(5e-3);
    expect(Math.abs(reference.attitude.final.yawDeg - mujoco.attitude.final.yawDeg)).toBeLessThan(1.2e-5);
    expect(Math.abs(reference.power.meanShaftPowerW - mujoco.power.meanShaftPowerW) / mujoco.power.meanShaftPowerW).toBeLessThan(2e-6);
  }, 120_000);
});
