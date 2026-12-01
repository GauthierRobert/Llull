/** check_motion_truth engines ["reference"] (DRV-V1): VC-DRV-31 on documents, VC-DRV-32 Andrews' squeezer, the refusals and the item thresholds. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine, setReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { crossCheckItems, referenceBudgetItem } from '@dynamics/sim/truth/crossCheckItems';
import type { RunData } from '@dynamics/sim/runData';
import { runSteps } from '../drives/fixtures';
import { servoSizingDoc } from '../drives/sizingFixtures';
import { quadDrone } from '../flight/flightFixture';
import { ANDREWS, ANDREWS_JOINTS } from './andrewsModel';
import { andrewsDocument } from './andrewsDocument';

interface Item {
  code: string;
  status: string;
  ids: string[];
  values: Record<string, number>;
  note?: string;
}
interface Truth {
  verdict: string;
  items: Item[];
}
const truthOf = (doc: CadDocument, params: Record<string, unknown>): Truth => execute(doc, 'check_motion_truth', params).data as Truth;
const crossCheck = (truth: Truth): Item => {
  const found = truth.items.filter((item) => item.code === 'DRV_ENGINE_CROSSCHECK');
  expect(found).toHaveLength(1);
  return found[0] as Item;
};

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
  setReferencePhysicsEngine(createReferencePhysics());
});
afterAll(() => {
  setPhysicsEngine(null);
  setReferencePhysicsEngine(null);
});

describe('the cross-check on documents (VC-DRV-31)', () => {
  it('a compound pendulum (open chain) agrees with the reference engine within 1e-6 rad: DRV_ENGINE_CROSSCHECK passes', () => {
    const plan = JSON.parse(
      readFileSync('docs/physics/10-rigid-body-dynamics/validation/plans/rbd_compound_pendulum.plan.json', 'utf8'),
    ) as { command: string; params: Record<string, unknown> }[];
    const doc = runSteps(plan.filter((step) => step.command !== 'simulate_motion')).doc;
    const item = crossCheck(truthOf(doc, { duration: 1, timestep: 5e-4, engines: ['reference'], level: 'quick' }));
    expect(item.status).toBe('pass');
    expect(item.values['worstDifference'] ?? 1).toBeLessThan(1e-6);
    expect(item.values['jointsCompared']).toBe(1);
    expect(item.note).toMatch(/MuJoCo .* against llull reference engine/);
  });

  it('a lossy gear train (efficiency scheduled from the transmitted force) is cross-checked against MuJoCo, not skipped', () => {
    const truth = truthOf(servoSizingDoc({ grade: 'B' }), { duration: 0.2, engines: ['reference'], outputs: ['j_load.finalPosition'] });
    const item = crossCheck(truth);
    expect(item.status).toBe('pass');
    expect(item.values['worstDifference'] ?? 1).toBeLessThan(1e-6);
  });

  it('a base simulation that refuses leaves the cross-check not_run with that reason', () => {
    const truth = truthOf(servoSizingDoc({ grade: 'B' }), { duration: 0.1, timestep: 3e-4, engines: ['reference'] });
    expect(crossCheck(truth)).toMatchObject({ status: 'not_run' });
    expect(crossCheck(truth).note).toMatch(/base simulation did not run/);
  });

  it('without engines the check does not run the reference engine', () => {
    const truth = truthOf(servoSizingDoc({ grade: 'B' }), { duration: 0.1, outputs: ['j_load.finalPosition'] });
    expect(truth.items.some((item) => item.code === 'DRV_ENGINE_CROSSCHECK')).toBe(false);
  });
});

describe("Andrews' squeezer as a document (VC-DRV-32)", () => {
  const doc = andrewsDocument();

  it('on the reference engine the seven angles at t = 0.03 s are within 1e-6 rad of the Bari reference', () => {
    setPhysicsEngine(createReferencePhysics());
    const result = execute(doc, 'simulate_motion', { duration: ANDREWS.tEnd, timestep: 3e-4, detail: 'series', reactions: 'off' });
    const series = (result.data as { series: { jointPosition: Record<string, number[]> } }).series;
    ANDREWS_JOINTS.forEach((joint, i) => {
      const angle = (ANDREWS.q0[i] ?? 0) + (series.jointPosition[joint]?.at(-1) ?? Number.NaN);
      expect(Math.abs(angle - (ANDREWS.reference.q[i] ?? 0)), joint).toBeLessThan(1e-6);
    });
  });

  it('check_motion_truth with the reference cross-check: the engines agree and the verdict is trusted', async () => {
    setPhysicsEngine(await createMujocoPhysics());
    const truth = truthOf(doc, { duration: ANDREWS.tEnd, timestep: 2e-5, engines: ['reference'], level: 'quick' });
    const item = crossCheck(truth);
    expect(item.status).toBe('pass');
    expect(item.values['jointsCompared']).toBe(7);
    expect(item.values['worstDifference'] ?? 1).toBeLessThan(1e-4);
    expect(truth.verdict).toBe('trusted');
  }, 120_000);
});

describe('DRV_ENGINE_CROSSCHECK thresholds', () => {
  const run = (position: number[], extra: Partial<RunData> = {}): RunData =>
    ({
      engine: 'A',
      samples: position.length,
      series: { times: position.map((_, k) => k), jointPosition: { j: position }, jointVelocity: {} },
      ...extra,
    }) as unknown as RunData;
  const base = run([0, 1, 2]);

  it('passes up to 1e-6 (open chain), warns up to 1e-5, fails beyond', () => {
    expect(crossCheckItems(base, run([0, 1, 2 + 5e-7]))[0]?.status).toBe('pass');
    expect(crossCheckItems(base, run([0, 1, 2 + 5e-6]))[0]?.status).toBe('warn');
    const failing = crossCheckItems(base, run([0, 1 + 1e-3, 2]))[0];
    expect(failing).toMatchObject({ status: 'fail', ids: ['j'] });
    expect(failing?.values).toMatchObject({ atTimeS: 1, jointsCompared: 1 });
    expect(failing?.remediation).toMatch(/timestep/);
  });

  it('allows 1e-4 when the model has loop closures', () => {
    const looped = run([0, 1, 2], { loops: { count: 1, ids: ['l'], residualM: 0, tier: 'pass', passM: 1e-6, failM: 1e-5 } });
    expect(crossCheckItems(looped, run([0, 1, 2 + 5e-5]))[0]?.status).toBe('pass');
    expect(crossCheckItems(looped, run([0, 1, 2 + 5e-5]))[0]?.threshold?.value).toBe(1e-4);
  });

  it('keeps a NaN difference once seen: the item fails', () => {
    expect(crossCheckItems(base, run([0, Number.NaN, 1]))[0]?.status).toBe('fail');
  });

  it('names the base step in the note and refuses a run above the reference step budget with a named not_run', () => {
    expect(crossCheckItems({ ...base, timestep: 0.002 } as RunData, run([0, 1, 2]))[0]?.note).toMatch(/dt 0.002 s/);
    expect(referenceBudgetItem({ duration: 10, timestep: 1e-3 } as RunData)).toBeNull();
    const over = referenceBudgetItem({ duration: 100, timestep: 1e-4 } as RunData);
    expect(over).toMatchObject({ code: 'DRV_ENGINE_CROSSCHECK', status: 'not_run' });
    expect(over?.note).toMatch(/budget of 200000 steps/);
  });

  it('is not_run when the series cannot be compared or the reference run refused', () => {
    expect(crossCheckItems(base, run([0, 1]))[0]?.status).toBe('not_run');
    expect(crossCheckItems(base, { ...run([0, 1, 2]), series: undefined } as unknown as RunData)[0]?.status).toBe('not_run');
    expect(crossCheckItems({ ...base, series: undefined } as unknown as RunData, run([0, 1, 2]))[0]?.status).toBe('not_run');
    expect(
      crossCheckItems(base, { ...run([0, 1, 2]), series: { ...(base.series as object), jointPosition: {} } } as unknown as RunData)[0]
        ?.status,
    ).toBe('not_run');
    expect(crossCheckItems(base, 'free body')[0]).toMatchObject({ status: 'not_run' });
  });
});

describe('the cross-check on a free body (flight)', () => {
  it('a quad with rotors in free flight is cross-checked against the reference engine (final position of the free body), not refused', () => {
    const doc = quadDrone();
    const truth = truthOf(doc, { duration: 0.5, timestep: 5e-4, engines: ['reference'], level: 'quick' });
    const item = crossCheck(truth);
    expect(item.status).toBe('pass');
    expect(item.values['worstDifference'] ?? 1).toBeLessThan(1e-9);
    expect(item.ids).toEqual(['frame']);
    expect(item.values['jointsCompared']).toBeGreaterThanOrEqual(1);
  });
});
