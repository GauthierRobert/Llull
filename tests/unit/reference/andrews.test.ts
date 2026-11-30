/** VC-RBD-01…04 on the reference engine: Andrews' squeezing mechanism (index-3, 7 bodies, 3 loops) against the Bari test-set values. */
import { describe, expect, it } from 'vitest';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { ANDREWS, ANDREWS_JOINTS, andrewsModel } from './andrewsModel';

describe("Andrews' squeezing mechanism on the reference engine", () => {
  const trace = createReferencePhysics().simulate(andrewsModel(), { duration: ANDREWS.tEnd, timestep: 3e-4, sampleInterval: ANDREWS.tEnd });

  it('the seven angles at t = 0.03 s match the Bari reference to 1e-6 rad (VC-RBD-01)', () => {
    ANDREWS_JOINTS.forEach((joint, i) => {
      const angle = (ANDREWS.q0[i] ?? 0) + (trace.jointPosition[joint]?.at(-1) ?? Number.NaN);
      expect(Math.abs(angle - (ANDREWS.reference.q[i] ?? 0)), joint).toBeLessThan(1e-6);
    });
    expect(trace.times).toEqual([0, 0.03]);
  });

  it('the angular velocities match to 1e-4 relative (VC-RBD-02)', () => {
    ANDREWS_JOINTS.forEach((joint, i) => {
      const reference = ANDREWS.reference.v[i] ?? 0;
      const rate = trace.jointVelocity[joint]?.at(-1) ?? Number.NaN;
      expect(Math.abs(rate - reference) / Math.abs(reference), joint).toBeLessThan(1e-4);
    });
  });

  it('keeps the loops closed to 1e-9 m (VC-RBD-04) and starts from rest', () => {
    expect(trace.loopResidual ?? 1).toBeLessThan(1e-9);
    expect(trace.jointVelocity['beta']?.[0]).toBe(0);
  });

  it('the start accelerations are the test set consistent values (VC-RBD-03)', () => {
    const early = createReferencePhysics().simulate(andrewsModel(), { duration: 1e-6, timestep: 1e-6, sampleInterval: 1e-6 });
    const [beta, theta] = ANDREWS.reference.initialAcc12;
    expect((early.jointVelocity['beta']?.at(-1) ?? 0) / 1e-6).toBeCloseTo(beta ?? 0, 1);
    expect((early.jointVelocity['Theta']?.at(-1) ?? 0) / 1e-6).toBeCloseTo(theta ?? 0, 1);
  });
});
