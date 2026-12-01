/** check_motion_truth engines ["reference"] (DRV-V1): VC-DRV-31 on documents, VC-DRV-32 Andrews' squeezer, the refusals and the item thresholds. */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { type PhysicsEngine, type SimulationTrace, setPhysicsEngine, setReferencePhysicsEngine } from '@core/dynamics/physicsEngine';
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

describe('DRV_ENGINE_CROSSCHECK on free bodies (scale and orientation)', () => {
  const free = (position: number[], quaternion: number[] = [1, 0, 0, 0]): RunData =>
    ({
      engine: 'A',
      samples: 2,
      series: { times: [0, 1], jointPosition: {}, jointVelocity: {} },
      freeBodies: { f: { finalPosition: position, finalOrientation: quaternion, finalVelocity: [0, 0, 0], speed: 0 } },
    }) as unknown as RunData;

  it('judges the position gap in metres: the same physical gap gives the same status in mm and m documents', () => {
    const metres = (gap: number): string | undefined => crossCheckItems(free([0, 0, 1]), free([0, 0, 1 + gap]), 1)[0]?.status;
    const millimetres = (gap: number): string | undefined =>
      crossCheckItems(free([0, 0, 1000]), free([0, 0, 1000 + 1000 * gap]), 0.001)[0]?.status;
    for (const gap of [5e-7, 5e-6, 1e-3]) expect(millimetres(gap)).toBe(metres(gap));
    expect([metres(5e-7), metres(5e-6), metres(1e-3)]).toEqual(['pass', 'warn', 'fail']);
  });

  it('compares the final orientation as the relative rotation angle (sign-free) and names the body', () => {
    const turn = (angle: number): number[] => [Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)];
    expect(
      crossCheckItems(
        free([0, 0, 0], turn(1)),
        free(
          [0, 0, 0],
          turn(1).map((c) => -c),
        ),
      )[0]?.status,
    ).toBe('pass');
    const warn = crossCheckItems(free([0, 0, 0], turn(1)), free([0, 0, 0], turn(1 + 5e-6)))[0];
    expect(warn).toMatchObject({ status: 'warn', ids: ['f'] });
    expect(warn?.values['worstDifference']).toBeCloseTo(5e-6, 9);
    expect(crossCheckItems(free([0, 0, 0], turn(1)), free([0, 0, 0], turn(1.1)))[0]?.status).toBe('fail');
  });

  it('is not_run when the counterpart has no such free body', () => {
    expect(crossCheckItems(free([0, 0, 0]), { ...free([0, 0, 0]), freeBodies: {} } as RunData)[0]?.status).toBe('not_run');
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

describe('DRV_ENGINE_CROSSCHECK compares the whole free-body trajectory', () => {
  const turn = (angle: number): number[] => [Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)];
  const track = (heights: number[], angles: number[]): RunData =>
    ({
      engine: 'A',
      samples: heights.length,
      series: { times: heights.map((_, k) => k * 0.5), jointPosition: {}, jointVelocity: {} },
      freeBodies: {
        f: {
          finalPosition: [0, 0, heights[heights.length - 1]],
          finalOrientation: turn(angles[angles.length - 1] ?? 0),
          finalVelocity: [0, 0, 0],
          speed: 0,
          track: { position: heights.map((z) => [0, 0, z]), orientation: angles.map(turn) },
        },
      },
    }) as unknown as RunData;
  const base = track([0, 1, 2, 3], [0, 0.1, 0.2, 0.3]);

  it('catches a mid-run position gap that the final pose hides, with the time of the maximum', () => {
    const item = crossCheckItems(base, track([0, 1, 2 + 2e-3, 3], [0, 0.1, 0.2, 0.3]), 1)[0];
    expect(item).toMatchObject({ status: 'fail', ids: ['f'] });
    expect(item?.values['freeBodyPositionDeviationM']).toBeCloseTo(2e-3, 12);
    expect(item?.values['freeBodyPositionAtTimeS']).toBe(1);
    expect(item?.values['freeBodyOrientationDeviationRad']).toBe(0);
    expect(item?.values['atTimeS']).toBe(1);
  });

  it('catches a mid-run orientation gap and reports it separately', () => {
    const item = crossCheckItems(base, track([0, 1, 2, 3], [0, 0.1 + 5e-6, 0.2, 0.3]))[0];
    expect(item?.status).toBe('warn');
    expect(item?.values['freeBodyOrientationDeviationRad']).toBeCloseTo(5e-6, 9);
    expect(item?.values['freeBodyOrientationAtTimeS']).toBe(0.5);
    expect(item?.values['freeBodyPositionDeviationM']).toBe(0);
  });

  it('judges the trajectory in metres and passes identical tracks', () => {
    expect(crossCheckItems(base, track([0, 1, 2, 3], [0, 0.1, 0.2, 0.3]))[0]?.status).toBe('pass');
    const millimetres = crossCheckItems(
      track([0, 1000, 2000, 3000], [0, 0, 0, 0]),
      track([0, 1000, 2000 + 2000, 3000], [0, 0, 0, 0]),
      0.001,
    )[0];
    expect(millimetres?.values['freeBodyPositionDeviationM']).toBeCloseTo(2, 9);
  });

  it('is not_run when the two tracks have different lengths, and falls back to the final pose without tracks', () => {
    expect(crossCheckItems(base, track([0, 1, 2], [0, 0.1, 0.2]))[0]?.status).toBe('not_run');
    const bare = (z: number): RunData =>
      ({
        ...base,
        freeBodies: { f: { finalPosition: [0, 0, z], finalOrientation: [1, 0, 0, 0], finalVelocity: [0, 0, 0], speed: 0 } },
      }) as unknown as RunData;
    const item = crossCheckItems(bare(3), bare(3 + 5e-7))[0];
    expect(item?.status).toBe('pass');
    expect(item?.values['freeBodyPositionAtTimeS']).toBe(1.5);
  });

  it('end to end: a reference engine that differs only mid-run (final pose equal) fails check_motion_truth on the free body', () => {
    const real = createReferencePhysics();
    const disturbed: PhysicsEngine = {
      ...real,
      simulate: (model, options): SimulationTrace => {
        const trace = real.simulate(model, options);
        const mid = Math.floor(trace.times.length / 2);
        for (const positions of Object.values(trace.bodyPosition)) {
          const p = positions[mid];
          if (p !== undefined) positions[mid] = [p[0] + 0.01, p[1], p[2]];
        }
        return trace;
      },
    };
    const doc = quadDrone();
    const params = { duration: 0.5, timestep: 5e-4, engines: ['reference'], level: 'quick' };
    try {
      setReferencePhysicsEngine(disturbed);
      const item = crossCheck(truthOf(doc, params));
      expect(item.status).toBe('fail');
      expect(item.ids).toEqual(['frame']);
      expect(item.values['freeBodyPositionDeviationM'] ?? 0).toBeGreaterThan(9e-3);
      expect(item.values['freeBodyPositionAtTimeS'] ?? 0).toBeGreaterThan(0);
      expect(item.values['freeBodyPositionAtTimeS'] ?? 1).toBeLessThan(0.5);
    } finally {
      setReferencePhysicsEngine(createReferencePhysics());
    }
    expect(crossCheck(truthOf(doc, params)).status).toBe('pass');
  }, 120_000);
});
