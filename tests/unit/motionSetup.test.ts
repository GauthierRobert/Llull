/** The guided motion set-up builds a mechanism that really moves: the plan it makes is run in the physics engine. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { SimulationData } from '@dynamics/index';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import {
  directionName,
  driverLabel,
  freeParts,
  GROUND,
  middleAxis,
  motionActions,
  motionProblem,
  motionTitle,
  movedPartName,
  movementOf,
  obviousAxis,
  type MotionDraft,
} from '@ui/panels/motion/motionDraft';

beforeAll(async () => setPhysicsEngine(await createMujocoPhysics()));
afterAll(() => setPhysicsEngine(null));

/** An arm 200 mm long, a shaft along Y at its left end, a slider. */
function model(): CadDocument {
  const actions = [
    { command: 'set_units', params: { units: 'mm' } },
    { command: 'add_box', as: 'arm', params: { size: [200, 20, 20], position: [100, 0, 0] } },
    { command: 'set_entity_name', params: { id: '$arm', name: 'Arm' } },
    { command: 'add_box', as: 'slider', params: { size: [20, 20, 20], position: [0, 200, 0] } },
    { command: 'set_entity_name', params: { id: '$slider', name: 'Slider' } },
  ];
  return execute(createEmptyDocument(), 'build_project', { actions }).document;
}

const idOf = (doc: CadDocument, name: string): string => Object.values(doc.entities).find((entity) => entity.name === name)?.id ?? '';
const draftOf = (partIds: string[], patch: Partial<MotionDraft>): MotionDraft => ({
  partIds,
  mount: GROUND,
  motion: 'turn',
  axis: { point: [0, 0, 0], direction: [0, 1, 0] },
  drive: 'none',
  speed: undefined,
  strength: undefined,
  ...patch,
});
const apply = (doc: CadDocument, draft: MotionDraft): CadDocument => {
  const result = execute(doc, 'build_project', { title: motionTitle(doc, draft), actions: motionActions(doc, draft) });
  expect(result.document, result.summary).not.toBe(doc);
  return result.document;
};
const simulate = (doc: CadDocument, duration: number): SimulationData => {
  const result = execute(doc, 'simulate_motion', { duration });
  if (result.data === undefined) throw new Error(result.summary);
  return result.data as SimulationData;
};

describe('motion set-up', () => {
  it('a hinged arm let go swings down', () => {
    const doc = model();
    const moving = apply(doc, draftOf([idOf(doc, 'Arm')], {}));
    const [joint] = Object.values(simulate(moving, 0.2).joints);
    // A uniform bar released level: 3g/2L = 73.6 rad/s2, less what the 20 mm depth adds to its inertia; 0.2 s is over half a radian.
    expect(Math.abs(joint?.finalPosition ?? 0)).toBeGreaterThan(0.5);
    expect(movementOf(moving)).toEqual({ [Object.keys(moving.dynamics?.bodies ?? {})[0] ?? '']: 'turns' });
  });

  it('a motor reaches the speed that was typed, turning and sliding', () => {
    const doc = model();
    const vertical = { point: [100, 0, 0], direction: [0, 0, 1] } as const;
    const turning = apply(doc, draftOf([idOf(doc, 'Arm')], { axis: vertical, drive: 'motor', speed: 60, strength: 5 }));
    const both = apply(
      turning,
      draftOf([idOf(doc, 'Slider')], {
        motion: 'slide',
        axis: { point: [0, 200, 0], direction: [1, 0, 0] },
        drive: 'motor',
        speed: 50,
        strength: 100,
      }),
    );
    const run = simulate(both, 1);
    const joints = Object.values(run.joints);
    expect(joints.find(({ kind }) => kind === 'revolute')?.finalRpm).toBeCloseTo(60, 0);
    expect(joints.find(({ kind }) => kind === 'prismatic')?.finalVelocity).toBeCloseTo(0.05, 3);
    expect(Object.values(movementOf(both))).toEqual(['turns, motor', 'slides, motor']);
    expect(Object.keys(run.joints).map((id) => movedPartName(both, id))).toEqual(['Arm', 'Slider']);
    expect(Object.keys(run.motors).map((id) => driverLabel(both, id, 'motor'))).toEqual(['Arm motor', 'Slider motor']);
    expect(driverLabel(both, 'gone', 'motor')).toBe('gone');
    expect(freeParts(both)).toEqual([]);
  });

  it('a part can be mounted on another moving part, or on nothing', () => {
    const doc = model();
    const first = apply(doc, draftOf([idOf(doc, 'Arm')], {}));
    const [arm] = Object.keys(first.dynamics?.bodies ?? {});
    const second = apply(first, draftOf([idOf(doc, 'Slider')], { mount: arm ?? '' }));
    expect(Object.values(second.dynamics?.joints ?? {})[1]?.parent).toBe(arm);
    const loose = apply(first, draftOf([idOf(doc, 'Slider')], { motion: 'free', axis: null }));
    expect(Object.values(movementOf(loose))).toEqual(['turns', 'free']);
  });

  it('says what is missing', () => {
    expect(motionProblem(draftOf([], {}))).toBe('Choose the part that moves.');
    expect(motionProblem(draftOf(['a'], { axis: null }))).toBe('Choose what it turns on.');
    expect(motionProblem(draftOf(['a'], { axis: null, motion: 'slide' }))).toBe('Choose the direction it slides in.');
    expect(motionProblem(draftOf(['a'], { axis: null, motion: 'free' }))).toBeNull();
    expect(motionProblem(draftOf(['a'], { drive: 'motor' }))).toBe('Give the speed of the motor.');
    expect(motionProblem(draftOf(['a'], { drive: 'motor', speed: 10 }))).toBe('Give the strength of the motor.');
    expect(motionProblem(draftOf(['a'], { drive: 'motor', speed: -10, strength: 1 }))).toBeNull();
  });

  it('finds the axis of a cylinder, or one through the middle of the parts', () => {
    const doc = model();
    const { document, affected } = execute(doc, 'add_cylinder', {
      radius: 5,
      height: 40,
      position: [10, 20, 30],
      rotation: [Math.PI / 2, 0, 0],
    });
    const axis = obviousAxis(document, [affected[0] ?? '']);
    expect(axis?.point).toEqual([10, 20, 30]);
    expect(Math.abs(axis?.direction[1] ?? 0)).toBeCloseTo(1, 9);
    expect(obviousAxis(doc, [idOf(doc, 'Arm')])).toBeNull();
    expect(middleAxis(doc, [idOf(doc, 'Arm'), idOf(doc, 'Slider')], 'z')).toEqual({ point: [95, 100, 0], direction: [0, 0, 1] });
    expect(middleAxis(doc, [], 'z')).toBeNull();
    expect(
      (
        [
          [0, 0, -1],
          [1, 0, 0],
          [0, 1, 0],
          [0.7, 0.7, 0],
        ] as const
      ).map(directionName),
    ).toEqual(['vertical', 'along X', 'along Y', 'tilted']);
  });
});
