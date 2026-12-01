/** DRV_STOP_INERTIA_VARIES on per-step rows (spec 13.48): clamped steps warn, never-in-reach says so. */
import { describe, expect, it } from 'vitest';
import { createDynamicsModel, type DynamicsModel } from '@core/model/dynamics';
import type { RunData } from '@dynamics/sim/runData';
import { inertiaVariationItems } from '@dynamics/sim/truth/softnessItems';
import { buildTopology, isRefusal } from '@dynamics/sim/topology';

const dynamics: DynamicsModel = {
  ...createDynamicsModel(),
  transmissions: { g: { kind: 'gear', id: 'g', driver: 'a', driven: 'b', ratio: 1, backlashInertia: 'per_step' } },
};
const topology = buildTopology(createDynamicsModel());
if (isRefusal(topology)) throw new Error('empty model refused');

const run = (stats: { steps: number; clampedSteps: number } | undefined): RunData =>
  ({
    stops: { g: { peakPenetration: 1e-4, peakForce: 1, effectiveInertia: 1e-4 } },
    ...(stats === undefined ? {} : { stopInertia: { g: { ...stats, minInertia: 4e-3, maxInertia: 4e-3, maxOmegaDt: 0.1 } } }),
  }) as unknown as RunData;
const itemOf = (data: RunData): ReturnType<typeof inertiaVariationItems>[number] | undefined =>
  inertiaVariationItems(data, dynamics, topology)[0];

describe('inertiaVariationItems on a per_step backlash', () => {
  it('clamped steps warn, name the floor and are unverified', () => {
    const item = itemOf(run({ steps: 10, clampedSteps: 3 }));
    expect(item?.status).toBe('warn');
    expect(item?.values?.['clampedSteps']).toBe(3);
    expect(item?.note).toMatch(/3 step\(s\) floored at wn · dt = 0\.1/);
    expect(item?.unverified).toBe(true);
  });

  it('no clamped steps pass and say re-measured each step', () => {
    const item = itemOf(run({ steps: 10, clampedSteps: 0 }));
    expect(item?.status).toBe('pass');
    expect(item?.note).toMatch(/re-measured each step/);
  });

  it('never in reach (no stats, or zero steps) passes and says the start-pose inertia was used', () => {
    for (const stats of [undefined, { steps: 0, clampedSteps: 0 }]) {
      const item = itemOf(run(stats));
      expect(item?.status).toBe('pass');
      expect(item?.note).toMatch(/never in reach, start-pose inertia used/);
    }
  });
});
