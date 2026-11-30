/** run_flight detail "poses" and render_motion `flightScenario` (13 FLT M2b): a flown run replays through the motion renderer. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp } from '../../helpers/expectNoOp';
import { quadDrone, step } from './flightFixture';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const flying = (): CadDocument => {
  const doc = step(quadDrone(), 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc;
  return step(doc, 'define_flight_scenario', { body: 'frame', controller: 'fc', durationS: 1, id: 's' }).doc;
};

interface Poses {
  times: number[];
  bodies: Record<string, { position: number[][]; orientation: number[][] }>;
}

describe('flight replay', () => {
  it('run_flight detail "poses" adds series and body poses in document units; summary and series stay without them', () => {
    const doc = flying();
    const result = execute(doc, 'run_flight', { scenario: 's', detail: 'poses', sampleRate: 20 });
    const data = result.data as { series?: unknown; poses?: Poses };
    expect(data.series).toBeDefined();
    const poses = data.poses;
    const track = poses?.bodies['frame'];
    expect(poses?.times.length).toBe(track?.position.length);
    expect(track?.orientation.length).toBe(poses?.times.length);
    // a hover of a drone at the origin: the centre of mass stays within a few mm (document units are mm)
    for (const point of track?.position ?? []) expect(Math.hypot(...point)).toBeLessThan(20);
    const series = execute(doc, 'run_flight', { scenario: 's', detail: 'series' }).data as { poses?: unknown };
    expect(series.poses).toBeUndefined();
    expect((execute(doc, 'run_flight', { scenario: 's' }).data as { series?: unknown }).series).toBeUndefined();
  });

  it('render_motion flightScenario draws frames of the flown run over the scenario duration', () => {
    const result = execute(flying(), 'render_motion', { flightScenario: 's', frames: 3, trace: 'frame', width: 120, height: 90 });
    expect(result.error).toBeUndefined();
    const data = result.data as { duration: number; frames: { time: number }[]; trace?: Record<string, unknown[]> };
    expect(data.duration).toBeCloseTo(1, 2);
    expect(data.frames.map((frame) => frame.time)).toHaveLength(3);
    expect(data.trace?.['frame']?.length).toBeGreaterThan(2);
  });

  it('is deterministic (two poses runs are equal) and pure (render_motion leaves the document as it was)', () => {
    const doc = flying();
    const before = structuredClone(doc);
    const first = execute(doc, 'run_flight', { scenario: 's', detail: 'poses', sampleRate: 20 }).data as { poses: Poses };
    const second = execute(doc, 'run_flight', { scenario: 's', detail: 'poses', sampleRate: 20 }).data as { poses: Poses };
    expect(second.poses).toEqual(first.poses);
    const result = execute(doc, 'render_motion', { flightScenario: 's', frames: 2, width: 100, height: 80 });
    expect(result.error).toBeUndefined();
    expect(doc).toEqual(before);
    expect(result.document).toEqual(before);
  });

  it('refuses an unknown scenario with the run_flight reason and times past the flight', () => {
    const doc = flying();
    expectNoOp(execute(doc, 'render_motion', { flightScenario: 'ghost' }), doc, 'did not run');
    expectNoOp(execute(doc, 'render_motion', { flightScenario: 's', times: [5] }), doc, 'exceed the flight duration');
  });
});
