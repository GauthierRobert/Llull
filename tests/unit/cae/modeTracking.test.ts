/** 14 FLL-D27: mode tracking of a spin sweep by MAC: the assignment, the tracker on synthetic matrices (incl. the near-perfect exchange), the .frd split, and check_rotor_resonance on tracked lines. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeResultsArtifact } from '@core/model/analysis';
import { eigenReport } from '@cae/results/eigenReport';
import { bestAssignment, firstAmbiguousSegment, MAC_MIN, segmentAmbiguous, trackModes } from '@cae/flightLoads/modeTracking';
import { macMatrix, splitSpinResults } from '@cae/results/spinModes';
import { modeSets } from '@cae/results/modeSets';
import { sweepTracking } from '@cae/flightLoads/sweepData';
import { eigenCase, spinModalDat } from './eigenFixtures';
import { mustRun } from './deckFixtures';

type Macs = readonly (readonly (readonly number[])[])[];

const SWAP = [
  [0, 1],
  [1, 0],
];
const SAME = [
  [1, 0],
  [0, 1],
];

describe('bestAssignment (maximum total MAC)', () => {
  it('identity and permutation matrices', () => {
    expect(
      bestAssignment([
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ]),
    ).toEqual([0, 1, 2]);
    expect(bestAssignment(SWAP)).toEqual([1, 0]);
    expect(
      bestAssignment([
        [0, 0, 1],
        [1, 0, 0],
        [0, 1, 0],
      ]),
    ).toEqual([2, 0, 1]);
    expect(bestAssignment([])).toEqual([]);
  });

  it('is the global optimum, not the greedy row maximum: row 0 gives way to row 1 (1.75 against 1.0)', () => {
    expect(
      bestAssignment([
        [0.9, 0.85],
        [0.9, 0.1],
      ]),
    ).toEqual([1, 0]);
  });
});

describe('trackModes on synthetic MAC matrices', () => {
  it('the near-perfect exchange (A 20 -> 58 Hz, B 60 -> 22 Hz, sorted [20, 60] -> [22, 58]) is a permutation: both lines swap sorted position with MAC 1', () => {
    const tracking = trackModes([SWAP]);
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(tracking.position).toEqual([
      [0, 1],
      [1, 0],
    ]);
    expect(tracking.mac).toEqual([[1], [1]]);
    expect(firstAmbiguousSegment(tracking, 0)).toBe(-1);
    expect(segmentAmbiguous(tracking, 0)).toBe(false);
  });

  it('chains the permutations across segments: swap, identity, swap', () => {
    const tracking = trackModes([SWAP, SAME, SWAP]);
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(tracking.position[0]).toEqual([0, 1, 1, 0]);
    expect(tracking.position[1]).toEqual([1, 0, 0, 1]);
  });

  it('mixing modes (MAC 0.55 / 0.45) are ambiguous on that segment only; a clean pair next to it is not', () => {
    const tracking = trackModes([
      [
        [0.99, 0, 0],
        [0, 0.55, 0.45],
        [0, 0.45, 0.55],
      ],
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
    ]);
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(MAC_MIN).toBe(0.8);
    expect(firstAmbiguousSegment(tracking, 0)).toBe(-1);
    expect(firstAmbiguousSegment(tracking, 1)).toBe(0);
    expect(firstAmbiguousSegment(tracking, 2)).toBe(0);
    expect(segmentAmbiguous(tracking, 0)).toBe(true);
    expect(segmentAmbiguous(tracking, 1)).toBe(false);
  });

  it('a NaN MAC is ambiguous (never trusted)', () => {
    const tracking = trackModes([[[Number.NaN]]]);
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(firstAmbiguousSegment(tracking, 0)).toBe(0);
  });

  it('refuses empty and non-square matrices with a reason', () => {
    expect(trackModes([])).toContain('empty');
    expect(trackModes([[[1, 0]]])).toContain('not all');
    expect(trackModes([[[1]], SAME])).toContain('not all');
  });
});

describe('MAC of mode shapes from the .frd sets', () => {
  const set = (step: number, time: number, values: Record<string, number[]>): FeResultsArtifact['steps'][number] => ({
    step,
    time,
    fields: { DISP: { components: ['D1', 'D2', 'D3'], values } },
  });
  const shapeA = { '1': [1, 0, 0], '2': [2, 0, 0] };
  const shapeB = { '1': [0, 1, 0], '2': [0, 0, 1] };

  it('MAC is 1 for parallel shapes (any scale or sign) and 0 for orthogonal ones; a zero shape gives 0', () => {
    const mac = macMatrix(
      [Float64Array.from([1, 2, 3]), Float64Array.from([1, 0, 0])],
      [Float64Array.from([-2, -4, -6]), Float64Array.from([0, 1, 0]), new Float64Array(3)],
    );
    expect(mac).toEqual([
      [1, 0.285714, 0],
      [0.071429, 0, 0],
    ]);
  });

  it('keeps the first step as the mode sets and reduces every later modal step to a matrix against the step before', () => {
    const steps = [set(1, 20, shapeA), set(1, 60, shapeB), set(3, 22, shapeB), set(3, 58, shapeA), set(5, 25, shapeB), set(5, 55, shapeA)];
    const split = splitSpinResults(steps, 2);
    expect(split.steps).toEqual([steps[0], steps[1]]);
    expect(split.spinMac).toEqual([SWAP, SAME]);
  });

  it('passes the steps through without a sweep; an unexpected step count, a missing displacement or a node-less file drop the matrices but keep only the unspun sets', () => {
    const steps = [set(1, 20, shapeA), set(3, 22, shapeA)];
    expect(splitSpinResults(steps, 0).steps).toBe(steps);
    expect(splitSpinResults(steps, 2)).toEqual({ steps: [steps[0]] });
    expect(splitSpinResults([set(1, 20, shapeA), { step: 3, time: 22, fields: {} }], 1)).toEqual({ steps: [steps[0]] });
    expect(splitSpinResults([set(1, 20, shapeA), set(3, 22, shapeA), set(3, 58, shapeB)], 1)).toEqual({ steps: [steps[0]] });
    expect(splitSpinResults([set(1, 20, {}), set(3, 22, {})], 1)).toEqual({ steps: [set(1, 20, {})] });
    expect(splitSpinResults([], 1)).toEqual({ steps: [] });
  });

  it('modeSets keeps the sets of the first step only for a modal file that still holds spun steps', () => {
    const results = { steps: [set(1, 20, shapeA), set(1, 60, shapeB), set(3, 22, shapeB)] } as unknown as FeResultsArtifact;
    expect(modeSets(results, 'modal').map((entry) => entry.time)).toEqual([20, 60]);
  });
});

const DAT = spinModalDat([
  [20, 60],
  [22, 58],
]);

describe('spinMac in the modal report', () => {
  const reportOf = (spinMac: Macs | undefined): ReturnType<typeof eigenReport> => {
    const modal = eigenCase({ type: 'modal', spinRpm: [3000], dat: DAT, ...(spinMac === undefined ? {} : { spinMac }) });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (modal.results === null || analysis === undefined) throw new Error('no results');
    return eigenReport(analysis, modal.results);
  };

  it('is reported when there is one matrix per pair of steps with the sizes of the tables', () => {
    expect(reportOf([SWAP])).toMatchObject({ spinMac: [SWAP] });
  });

  it('is dropped when the count or a size does not fit, or a value is not finite', () => {
    expect(reportOf(undefined)).not.toHaveProperty('spinMac');
    expect(reportOf([SWAP, SWAP])).not.toHaveProperty('spinMac');
    expect(reportOf([[[1, 0]]])).not.toHaveProperty('spinMac');
    expect(reportOf([[[1], [0]]])).not.toHaveProperty('spinMac');
    expect(
      reportOf([
        [
          [Number.NaN, 0],
          [0, 1],
        ],
      ]),
    ).not.toHaveProperty('spinMac');
  });
});

describe('check_rotor_resonance on tracked lines', () => {
  const rotor = {
    id: 'r1',
    body: 'frame',
    hub: [0, 0, 0],
    axis: [0, 0, 1],
    spin: 'ccw',
    diameter: 0.254,
    thrustCoefficient: 0.1,
    powerCoefficient: 0.05,
    source: 'test',
    rpm: 3000,
  };
  interface Row {
    mode: number;
    status: string;
    reason: string | null;
    crossingRpm: number | null;
  }
  interface Data {
    rows: Row[];
    note: string;
    sweep: {
      tracking: {
        method: string;
        unavailable: string | null;
        ambiguousSegments: { fromRpm: number; toRpm: number; lines: { mode: number; mac: number }[] }[];
        lines: { mode: number; frequenciesHz: number[] }[];
      };
      tolerances: { macMin: number };
    };
  }

  const check = (spinMac: Macs | undefined): Data => {
    const modal = eigenCase({ type: 'modal', spinRpm: [3000], dat: DAT, ...(spinMac === undefined ? {} : { spinMac }) });
    let doc = mustRun(modal.recorded, 'add_rigid_body', {
      entityIds: [modal.bar.boxId],
      id: 'frame',
      massKg: 1,
      inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
    });
    doc = mustRun(doc, 'add_rotor', rotor);
    const params = {
      analysisId: modal.bar.analysisId,
      rpmBand: [100, 3000],
      harmonics: [1],
      marginThresholdPct: 5,
      marginSource: 'test requirement',
      plot: false,
    };
    const result = execute(doc, 'check_rotor_resonance', params, modal.ctx);
    expect(result.error, result.summary).toBeUndefined();
    return result.data as Data;
  };

  it('the near-perfect exchange is detected: tracked A 20 -> 58 Hz stays above the 1P ray (0 -> 50 Hz), tracked B 60 -> 22 Hz crosses it at 2045 rpm (sorted lines would put a crossing on mode 1 at 1250 rpm)', () => {
    const data = check([SWAP]);
    expect(data.sweep.tracking.method).toBe('mac');
    expect(data.sweep.tracking.ambiguousSegments).toEqual([]);
    expect(data.sweep.tracking.lines).toEqual([
      { mode: 1, frequenciesHz: [20, 58] },
      { mode: 2, frequenciesHz: [60, 22] },
    ]);
    expect(data.sweep.tolerances.macMin).toBe(0.8);
    expect(data.note).toContain('follow the mode shape');
    expect(data.rows.find((row) => row.mode === 1)?.crossingRpm).toBeNull();
    expect(data.rows.find((row) => row.mode === 2)?.crossingRpm).toBeCloseTo(2045.45, 1);
    expect(data.rows.map((row) => row.reason ?? '').filter((reason) => /ambiguous|sorted/.test(reason))).toEqual([]);
  });

  it('without stored mode shapes the lines are the sorted frequencies, the report says so, and the crossing sits on mode 1 at 1250 rpm (the case MAC corrects)', () => {
    const data = check(undefined);
    expect(data.sweep.tracking.method).toBe('sorted');
    expect(data.sweep.tracking.unavailable).toContain('no mode shapes');
    expect(data.rows.find((row) => row.mode === 1)?.crossingRpm).toBeCloseTo(1250, 0);
  });

  it('matrices that do not chain (non-square) fall back to the sorted lines with the reason', () => {
    const eigen = { spin: [{ rpm: 0 }, { rpm: 1 }], spinMac: [[[1, 0]]] } as unknown as Parameters<typeof sweepTracking>[0];
    const read = sweepTracking(eigen);
    expect(read.tracking).toBeNull();
    expect(read.reason).toContain('not all');
    expect(sweepTracking({} as Parameters<typeof sweepTracking>[0])).toEqual({ tracking: null, reason: null });
  });

  it('mixed shapes (MAC 0.55 / 0.45 below 0.8) are ambiguous: both rows are unknown with the tracking reason and the segment is listed', () => {
    const data = check([
      [
        [0.55, 0.45],
        [0.45, 0.55],
      ],
    ]);
    expect(data.sweep.tracking.ambiguousSegments).toEqual([
      {
        fromRpm: 0,
        toRpm: 3000,
        lines: [
          { mode: 1, mac: 0.55 },
          { mode: 2, mac: 0.55 },
        ],
      },
    ]);
    // mode 1 (the sorted line 20 -> 22 Hz) crosses the 1P ray at 1250 rpm: margin 0 still fails; mode 2 has no crossing and is unknown, not pass
    expect(data.rows.map((row) => row.status)).toEqual(['fail', 'unknown']);
    expect(data.rows.map((row) => row.reason)).toEqual([
      expect.stringContaining('tracking is ambiguous on 0..3000 rpm'),
      expect.stringContaining('tracking is ambiguous on 0..3000 rpm'),
    ]);
  });
});
