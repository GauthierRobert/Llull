/** 14 FLL-D27: mode tracking of a spin sweep by MAC: the assignment, the tracker on synthetic matrices (incl. the near-perfect exchange), the .frd split, and check_rotor_resonance on tracked lines. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeResultsArtifact } from '@core/model/analysis';
import { eigenReport } from '@cae/results/eigenReport';
import {
  bestAssignment,
  firstAmbiguousSegment,
  MAC_MIN,
  pairingAmbiguous,
  segmentAmbiguous,
  trackModes,
} from '@cae/flightLoads/modeTracking';
import { macMatrix, shapelessModes, splitSpinResults } from '@cae/results/spinModes';
import { buildDeckContext } from '@cae/decks/context';
import {
  RESULTS_CAP_BYTES,
  SPIN_MAC_NODE_CAP,
  SPIN_MIN_SAMPLES_PER_PART,
  SPIN_SHAPES_BUDGET_BYTES,
  WRITTEN_PER_NODE,
  spinMacSample,
  spinShapeBudgetBytes,
  spinShapeBudgetOf,
} from '@cae/decks/spinSample';
import { writeInp } from '@cae/decks/inpWriter';
import { sweepTracking, trackingCautions } from '@cae/flightLoads/sweepData';
import { enteredCoverage, enteredLines, enteredNote, type EnteredLine } from '@cae/flightLoads/enteredModes';
import { modeSets } from '@cae/results/modeSets';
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
    expect(trackModes([[[1, 0]], [[1]]])).toContain('followed by');
    expect(trackModes([[[1], [0]]])).toContain('followed by');
    expect(trackModes([[[1]], SAME])).toContain('followed by');
  });

  it('extraction margin: the unspun x spun matrix is padded, the lines are the unspun modes and may end above the n-th spun mode', () => {
    // 2 unspun modes, 4 spun at two speeds: unspun 1 -> spun 3 (index 2), unspun 2 -> spun 1; the second speed keeps the order
    const first = [
      [0, 0, 0.95, 0],
      [0.9, 0, 0, 0],
    ];
    const tracked = trackModes([
      first,
      [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
    ]);
    if (typeof tracked === 'string') throw new Error(tracked);
    expect(tracked.position).toEqual([
      [0, 2, 2],
      [1, 0, 0],
    ]);
    expect(tracked.mac[0]).toEqual([0.95, 1]);
    expect(tracked.competitor[0]).toEqual([0, 0]);
  });

  it('extraction margin: a spun table smaller than the unspun one is not trackable', () => {
    expect(trackModes([[[1], [0]]])).toContain('a step solved another number of modes');
  });
});

describe('a margin mode that enters inside the tracked lines (FLL-D38, FLL-D39)', () => {
  // unspun A 10 Hz, B 20 Hz (modes 2); spun (modes + 2): A 12, C 18, B 25, D 40, then A 14, C 17, B 30, D 41: C has MAC 1 with itself and sits on no line
  const m0 = [
    [1, 0, 0, 0],
    [0, 0, 1, 0],
  ];
  const identity = [0, 1, 2, 3].map((row) => [0, 1, 2, 3].map((column) => (row === column ? 1 : 0)));
  const eigen = {
    modes: [{ mode: 1 }, { mode: 2 }],
    spin: [
      { rpm: 0, frequenciesHz: [10, 20] },
      { rpm: 1000, frequenciesHz: [12, 18, 25, 40] },
      { rpm: 2000, frequenciesHz: [14, 17, 30, 41] },
    ],
  } as unknown as Parameters<typeof trackingCautions>[0];
  const tracking = trackModes([m0, identity]);
  const band = { low: 900, high: 1200 };

  it('is tracked as lines [[0,0,0],[1,2,2]] plus the untracked paths C and D from step 1, all with MAC 1', () => {
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(tracking.position).toEqual([
      [0, 0, 0],
      [1, 2, 2],
    ]);
    expect(tracking.mac.flat().every((value) => value === 1)).toBe(true);
    expect(tracking.untracked.map((path) => path.position)).toEqual([
      [1, 1],
      [3, 3],
    ]);
    expect(tracking.untracked.map((path) => path.mac)).toEqual([[1], [1]]);
    expect(tracking.untracked.map((path) => path.entryCompetitor)).toEqual([0, 0]);
  });

  it('is its own line from 1000 rpm: C (18 -> 17 Hz) is entered, D (above every line) is not, and no other line is flagged', () => {
    if (typeof tracking === 'string') throw new Error(tracking);
    const read = enteredLines(eigen, tracking, band);
    expect(read.blocked).toBeNull();
    expect(read.lines).toEqual([{ mode: 3, curve: { rpm: [1000, 2000], hz: [18, 17] }, entryRpm: 1000, entryHz: 18 }]);
    expect(trackingCautions(eigen, tracking, 1, band).size).toBe(0);
    expect(enteredLines(eigen, tracking, { high: 1000 }).lines).toEqual([]);
    expect(enteredNote(read.lines[0] as EnteredLine)).toContain('tracked from 1000 rpm (18 Hz)');
  });

  it('describes the coverage below the entry speed as such, and passes other coverage through', () => {
    const line = { mode: 3, curve: { rpm: [1000, 2000], hz: [18, 17] }, entryRpm: 1000, entryHz: 18 };
    expect(enteredCoverage(line, { low: 500, high: 1500 }, 'x')).toContain('below 1000 rpm where this entered mode first appears');
    expect(enteredCoverage(line, { low: 1000, high: 1500 }, null)).toBeNull();
    expect(enteredCoverage(line, { low: 500, high: 2500 }, 'above')).toBe('above');
    expect(enteredCoverage(line, null, null)).toBeNull();
  });

  it('is not flagged when the untracked margin mode lies above every line, or the band ends before it enters', () => {
    if (typeof tracking === 'string') throw new Error(tracking);
    const above = {
      ...eigen,
      spin: [
        { rpm: 0, frequenciesHz: [10, 20] },
        { rpm: 1000, frequenciesHz: [12, 35, 25, 40] },
        { rpm: 2000, frequenciesHz: [14, 36, 30, 41] },
      ],
    };
    expect(enteredLines(above as typeof eigen, tracking, band).lines).toEqual([]);
    expect(trackingCautions(above as typeof eigen, tracking, 1, band).size).toBe(0);
    expect(trackingCautions(eigen, tracking, 1, { low: 100, high: 500 }).size).toBe(0);
  });

  it('an entered mode whose own pairing is ambiguous (C mixes with D, MAC 0.55 / 0.45) keeps every row of the rotor unknown with the entered-mode caution', () => {
    const mixed = [
      [1, 0, 0, 0],
      [0, 0.55, 0, 0.45],
      [0, 0, 1, 0],
      [0, 0.45, 0, 0.55],
    ];
    const blocked = trackModes([m0, mixed]);
    if (typeof blocked === 'string') throw new Error(blocked);
    const cautions = trackingCautions(eigen, blocked, 1, band);
    expect([...cautions.keys()].sort()).toEqual([1, 2]);
    expect(cautions.get(1)).toContain('a mode entered the set at 1000 rpm (18 Hz');
    expect(cautions.get(1)).toContain('ambiguous below 0.8');
    expect(cautions.get(1)).toContain('raise modes');
    expect(enteredLines(eigen, blocked, band).lines).toEqual([]);
    // the ambiguous pairing lies above the band end: not judged
    expect(enteredLines(eigen, blocked, { high: 1000 }).blocked).toBeNull();
  });

  it('an entry whose shape matches an unspun mode (MAC 0.9) may be a line continuation: blocked; a shapeless entered mode is blocked; a NaN frequency is blocked', () => {
    const lookalike = trackModes([
      [
        [0.95, 0.9, 0, 0],
        [0, 0, 1, 0],
      ],
      identity,
    ]);
    if (typeof lookalike === 'string') throw new Error(lookalike);
    expect(lookalike.untracked[0]?.entryCompetitor).toBe(0.9);
    expect(enteredLines(eigen, lookalike, band).blocked).toContain('may be the continuation of a line');
    const shapeless = trackModes([m0, identity], [[], [1]]);
    if (typeof shapeless === 'string') throw new Error(shapeless);
    expect(enteredLines(eigen, shapeless, band).blocked).toContain('no nodal translation');
    if (typeof tracking === 'string') throw new Error(tracking);
    const nan = {
      ...eigen,
      spin: [eigen.spin?.[0], { rpm: 1000, frequenciesHz: [12, 18, 25, 40] }, { rpm: 2000, frequenciesHz: [14, Number.NaN, 30, 41] }],
    };
    expect(enteredLines(nan as unknown as typeof eigen, tracking, band).blocked).toContain('not a number');
  });
});

describe('check_rotor_resonance rows of an entered mode (FLL-D39)', () => {
  const m0 = [
    [1, 0, 0, 0],
    [0, 0, 1, 0],
  ];
  const identity = [0, 1, 2, 3].map((row) => [0, 1, 2, 3].map((column) => (row === column ? 1 : 0)));
  const mixed = [
    [1, 0, 0, 0],
    [0, 0.55, 0, 0.45],
    [0, 0, 1, 0],
    [0, 0.45, 0, 0.55],
  ];
  interface Data {
    rows: {
      mode: number;
      entered?: true;
      note?: string;
      status: string;
      reason: string | null;
      crossingRpm: number | null;
      minMarginPct: number | null;
    }[];
    status: string;
    sweep: { tracking: { entered: { mode: number; fromRpm: number; frequenciesHz: number[] }[] } };
  }
  const check = (spinMac: Macs, band: [number, number], harmonic: number, plot = false): Data => {
    const modal = eigenCase({
      type: 'modal',
      spinRpm: [1000, 2000],
      dat: spinModalDat([
        [10, 20],
        [12, 18, 25, 40],
        [14, 17, 30, 41],
      ]),
      spinMac,
    });
    let doc = mustRun(modal.recorded, 'add_rigid_body', {
      entityIds: [modal.bar.boxId],
      id: 'frame',
      massKg: 1,
      inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
    });
    doc = mustRun(doc, 'add_rotor', {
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
    });
    const result = execute(
      doc,
      'check_rotor_resonance',
      {
        analysisId: modal.bar.analysisId,
        rpmBand: band,
        harmonics: [harmonic],
        marginThresholdPct: 5,
        marginSource: 'test requirement',
        plot,
      },
      modal.ctx,
    );
    expect(result.error, result.summary).toBeUndefined();
    return result.data as Data;
  };

  it('3P lies above every line on 1000..2000 rpm: A, B and the entered row C (mode 3) all pass; D above the lines has no row', () => {
    const data = check([m0, identity], [1000, 2000], 3);
    expect(data.rows.map((row) => [row.mode, row.entered === true, row.status])).toEqual([
      [1, false, 'pass'],
      [2, false, 'pass'],
      [3, true, 'pass'],
    ]);
    expect(data.rows[2]?.note).toContain('entered mode');
    expect(data.sweep.tracking.entered).toEqual([{ mode: 3, fromRpm: 1000, frequenciesHz: [18, 17] }]);
  });

  it('judges the crossings of C: 1P (16.67 -> 18.33 Hz on 1000..1100 rpm) meets C at about 1075 rpm and fails, while A and B pass', () => {
    const data = check([m0, identity], [1000, 1100], 1);
    expect(data.rows.map((row) => [row.mode, row.status])).toEqual([
      [1, 'pass'],
      [2, 'pass'],
      [3, 'fail'],
    ]);
    expect(data.rows[2]?.crossingRpm).toBeCloseTo((19 * 60000) / 1060, 6);
  });

  it('a band below the entry speed is unknown for C with that reason, A and B stay judged', () => {
    const data = check([m0, identity], [500, 2000], 3);
    expect(data.rows.map((row) => [row.mode, row.status])).toEqual([
      [1, 'pass'],
      [2, 'pass'],
      [3, 'unknown'],
    ]);
    expect(data.rows[2]?.reason).toContain('below 1000 rpm where this entered mode first appears');
  });

  it('an entered mode whose line cannot be tracked keeps every row unknown with the entered-mode reason, and no entered row is made', () => {
    const data = check([m0, mixed], [1000, 2000], 3);
    expect(data.rows.map((row) => [row.mode, row.status])).toEqual([
      [1, 'unknown'],
      [2, 'unknown'],
    ]);
    expect(data.rows[0]?.reason).toContain('a mode entered the set at 1000 rpm');
    expect(data.status).toBe('unknown');
  });

  it('the Campbell SVG draws the entered line', () => {
    const modal = check([m0, identity], [1000, 2000], 3, true) as Data & { svg: string };
    expect(modal.svg).toContain('<polyline');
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
    expect(splitSpinResults([set(1, 20, shapeA), set(1, 60, shapeB), set(3, 22, shapeA)], 1)).toEqual({
      steps: [steps[0], set(1, 60, shapeB)],
    });
    expect(splitSpinResults([set(1, 20, {}), set(3, 22, {})], 1)).toEqual({ steps: [set(1, 20, {})] });
    expect(splitSpinResults([], 1)).toEqual({ steps: [] });
  });

  it('extraction margin: spun steps with more sets than the unspun one give a rectangular first matrix and square later ones', () => {
    const steps = [set(1, 20, shapeA), set(3, 22, shapeA), set(3, 58, shapeB), set(5, 25, shapeA), set(5, 55, shapeB)];
    const split = splitSpinResults(steps, 2);
    expect(split.steps).toEqual([steps[0]]);
    expect(split.spinMac).toEqual([[[1, 0]], SAME]);
    expect(split.spinShapeless).toHaveLength(3);
    // spun steps that differ in their number of sets are not comparable
    expect(splitSpinResults([set(1, 20, shapeA), set(3, 22, shapeA), set(3, 58, shapeB), set(5, 25, shapeA)], 2)).toEqual({
      steps: [steps[0]],
    });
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
    const eigen = { spin: [{ rpm: 0 }, { rpm: 1 }], spinMac: [[[1, 0]], [[1]]] } as unknown as Parameters<typeof sweepTracking>[0];
    const read = sweepTracking(eigen);
    expect(read.tracking).toBeNull();
    expect(read.reason).toContain('followed by');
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
          { mode: 1, mac: 0.55, competitor: 0.45 },
          { mode: 2, mac: 0.55, competitor: 0.45 },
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

describe('sampled spun shapes, shapeless modes (FLL-D33)', () => {
  const set = (step: number, time: number, values: Record<string, number[]>): FeResultsArtifact['steps'][number] => ({
    step,
    time,
    fields: { DISP: { components: ['D1', 'D2', 'D3'], values } },
  });

  it('the MAC runs over the nodes the unspun and the spun sets share, id-sorted, and the count is returned', () => {
    const full = (value: number[]): Record<string, number[]> => ({ '1': value, '2': value, '3': [9, 9, 9], '10': [0, 0, 0] });
    const sampled = (value: number[]): Record<string, number[]> => ({ '1': value, '10': [0, 0, 0], '2': value });
    const split = splitSpinResults(
      [set(1, 20, full([1, 0, 0])), set(1, 60, full([0, 1, 0])), set(3, 22, sampled([0, 1, 0])), set(3, 58, sampled([1, 0, 0]))],
      1,
    );
    expect(split.spinMacNodes).toBe(3);
    expect(split.spinMac).toEqual([SWAP]);
    expect(split.spinShapeless).toEqual([[], []]);
  });

  it('a shape with a negligible norm (below 1e-3 of the largest of its step) is shapeless; its MAC row and column are zero so its noise does not steer the others', () => {
    expect(shapelessModes([Float64Array.from([1, 0, 0]), Float64Array.from([1e-4, 0, 0]), Float64Array.from([0, 0.5, 0])])).toEqual([1]);
    expect(shapelessModes([new Float64Array(3)])).toEqual([0]);
    const nodes = (a: number[], b: number[]): Record<string, number[]> => ({ '1': a, '2': b });
    const split = splitSpinResults(
      [
        set(1, 20, nodes([1, 0, 0], [0, 0, 0])),
        set(1, 60, nodes([1e-6, 0, 0], [1e-6, 0, 0])),
        set(3, 21, nodes([1, 0, 0], [0, 0, 0])),
        set(3, 61, nodes([2e-6, 0, 0], [1e-6, 0, 0])),
      ],
      1,
    );
    expect(split.spinShapeless).toEqual([[1], [1]]);
    expect(split.spinMac).toEqual([
      [
        [1, 0],
        [0, 0],
      ],
    ]);
  });

  it('a shapeless line is named as such in the caution, not as an exchanged identity; the highest extracted mode gets the raise-modes remedy', () => {
    const spin = [
      { rpm: 0, frequenciesHz: [20, 60] },
      { rpm: 3000, frequenciesHz: [22, 58] },
    ];
    const eigen = { kind: 'modal', modes: [1, 2].map((mode) => ({ mode, frequencyHz: 30 })), spin } as unknown as Parameters<
      typeof trackingCautions
    >[0];
    const band = { low: 100, high: 3000 };
    const shapeless = trackModes([SAME.map((line) => line.map(() => 0))], [[1], []]);
    if (typeof shapeless === 'string') throw new Error(shapeless);
    expect(shapeless.shapeless).toEqual([false, true]);
    const cautions = trackingCautions(eigen, shapeless, 1, band);
    expect(cautions.get(2)).toContain('no nodal translation');
    const mixed = trackModes([
      [
        [0.55, 0.45],
        [0.45, 0.55],
      ],
    ]);
    if (typeof mixed === 'string') throw new Error(mixed);
    const reasons = trackingCautions(eigen, mixed, 1, band);
    expect(reasons.get(1)).not.toContain('raise modes');
    expect(reasons.get(2)).toContain('raise modes above the highest excitation frequency');
    const lower = trackModes([
      [
        [0.55, 0.45, 0],
        [0.45, 0.55, 0],
        [0, 0, 1],
      ],
    ]);
    if (typeof lower === 'string') throw new Error(lower);
    const three = {
      ...eigen,
      modes: [1, 2, 3].map((mode) => ({ mode, frequencyHz: 30 })),
      spin: spin.map((point) => ({ ...point, frequenciesHz: [...point.frequenciesHz, 90] })),
    };
    expect(trackingCautions(three as unknown as typeof eigen, lower, 1, band).get(2)).not.toContain('raise modes');
  });

  it('two modes equal at the sampled nodes and different elsewhere give MAC 1 everywhere: both lines are ambiguous (a competitor at or above macMin), never silently paired', () => {
    const unspunA = { '1': [1, 0, 0], '2': [1, 0, 0], '3': [5, 0, 0] };
    const unspunB = { '1': [1, 0, 0], '2': [1, 0, 0], '3': [0, 5, 0] };
    const sampled = { '1': [1, 0, 0], '2': [1, 0, 0] };
    const split = splitSpinResults([set(1, 20, unspunA), set(1, 60, unspunB), set(3, 22, sampled), set(3, 58, sampled)], 1);
    expect(split.spinMacNodes).toBe(2);
    expect(split.spinMac).toEqual([
      [
        [1, 1],
        [1, 1],
      ],
    ]);
    const tracking = trackModes(split.spinMac ?? []);
    if (typeof tracking === 'string') throw new Error(tracking);
    expect(tracking.competitor).toEqual([[1], [1]]);
    expect(pairingAmbiguous(tracking, 0, 0)).toBe(true);
    expect(firstAmbiguousSegment(tracking, 1)).toBe(0);
    const eigen = {
      kind: 'modal',
      modes: [1, 2].map((mode) => ({ mode, frequencyHz: 30 })),
      spin: [
        { rpm: 0, frequenciesHz: [20, 60] },
        { rpm: 3000, frequenciesHz: [22, 58] },
      ],
    } as unknown as Parameters<typeof trackingCautions>[0];
    const cautions = trackingCautions(eigen, tracking, 1, { low: 100, high: 3000 });
    expect(cautions.get(1)).toContain('indistinguishable on the compared nodes');
    expect(cautions.get(2)).toContain('indistinguishable on the compared nodes');
  });

  describe('the spun shapes go on a node set', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: [1000, 2000] });
    const ctxOf = (mesh: typeof modal.mesh, doc = modal.recorded): NonNullable<ReturnType<typeof buildDeckContext>> => {
      const ctx = buildDeckContext(doc, modal.bar.analysisId, mesh);
      if (ctx === null) throw new Error('no context');
      return ctx;
    };
    /** A mesh of tets over consecutive node ids, one block per part (`entityId`: node count); node ids run on across the parts. */
    const meshOf = (parts: Record<string, number>): typeof modal.mesh => {
      let next = 1;
      const nodes: [number, number, number, number][] = [];
      const blocks = Object.entries(parts).map(([entityId, count]) => {
        const elements: number[][] = [];
        for (let index = 0; index < count; index += 4) {
          const ids = [0, 1, 2, 3].map((offset) => next + Math.min(index + offset, count - 1));
          elements.push([elements.length + 1, ...ids]);
        }
        for (let index = 0; index < count; index += 1) nodes.push([next + index, index, 0, 0]);
        next += count;
        return { type: 'C3D4' as const, entityId, elements };
      });
      return { ...modal.mesh, nodes, blocks };
    };
    const withCase = (patch: Record<string, unknown>): typeof modal.recorded => {
      const analysis = modal.recorded.analysis;
      const base = analysis?.cases[modal.bar.analysisId];
      if (analysis === undefined || base === undefined) throw new Error('no case');
      return { ...modal.recorded, analysis: { ...analysis, cases: { ...analysis.cases, [modal.bar.analysisId]: { ...base, ...patch } } } };
    };

    it('every node up to the cap; above it an even sample of at most 2000 ids', () => {
      const small = spinMacSample(ctxOf(modal.mesh));
      expect(small?.nodes).toEqual(
        [...new Set(modal.mesh.blocks.flatMap((block) => block.elements.flatMap((element) => element.slice(1))))].sort((a, b) => a - b),
      );
      const big = spinMacSample(ctxOf(meshOf({ part: 5000 })));
      expect(big?.count).toBe(SPIN_MAC_NODE_CAP);
      expect(big?.nodes?.slice(0, 3)).toEqual([1, 3, 6]);
      expect(new Set(big?.nodes).size).toBe(SPIN_MAC_NODE_CAP);
    });

    it('a small part keeps at least 50 samples although its share of the nodes would give it 29 (4000 + 60 nodes)', () => {
      const mesh = meshOf({ big: 4000, small: 60 });
      const sample = spinMacSample(ctxOf(mesh))?.nodes ?? [];
      const smallIds = new Set(mesh.blocks[1]?.elements.flatMap((element) => element.slice(1)));
      expect(sample.filter((id) => smallIds.has(id)).length).toBeGreaterThanOrEqual(SPIN_MIN_SAMPLES_PER_PART);
      expect(sample.length).toBeLessThanOrEqual(SPIN_MAC_NODE_CAP);
      expect(sample.length).toBeGreaterThan(1900);
      // fewer nodes than the minimum: all of them; many parts: the minimum shrinks to cap / parts
      expect(new Set(spinMacSample(ctxOf(meshOf({ big: 4000, tiny: 10 })))?.nodes).size).toBeLessThanOrEqual(SPIN_MAC_NODE_CAP);
      const many = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`p${index}`, 60]));
      expect(spinMacSample(ctxOf(meshOf(many)))?.count).toBeLessThanOrEqual(SPIN_MAC_NODE_CAP);
    });

    it('the budget is the 64 MiB default, reduced to what the results cap leaves after the estimated unspun modes (solid x 1, shell x 3, beam x 8)', () => {
      const [modes, nodes] = [1100, 4000];
      const mesh = meshOf({ [modal.bar.boxId]: nodes });
      const budget = (patch: Record<string, unknown>): number => spinShapeBudgetBytes(ctxOf(mesh, withCase({ modes, ...patch })));
      expect(spinShapeBudgetBytes(ctxOf(modal.mesh))).toBe(SPIN_SHAPES_BUDGET_BYTES);
      // 4000 nodes x 1100 modes x 50 bytes = 220 MB of unspun modes: 256 MiB - 200 MB < 64 MiB
      expect(budget({})).toBe(RESULTS_CAP_BYTES - 4000 * modes * 50);
      expect(budget({})).toBeLessThan(SPIN_SHAPES_BUDGET_BYTES);
      const parts = (kind: string): Record<string, unknown> => ({ parts: { [modal.bar.boxId]: { kind } } });
      expect(budget(parts('shell'))).toBe(0);
      expect(WRITTEN_PER_NODE).toEqual({ solid: 1, shell: 3, plane_stress: 3, plane_strain: 3, beam: 8 });
      const small = withCase({ modes: 10, ...parts('shell') });
      expect(spinShapeBudgetBytes(ctxOf(meshOf({ [modal.bar.boxId]: 1000 }), small))).toBe(SPIN_SHAPES_BUDGET_BYTES);
      expect(spinShapeBudgetBytes(ctxOf(meshOf({ [modal.bar.boxId]: 1000 }), withCase({ modes: 10000, ...parts('shell') })))).toBe(
        Math.max(0, Math.min(SPIN_SHAPES_BUDGET_BYTES, RESULTS_CAP_BYTES - 1000 * 3 * 10000 * 50)),
      );
      expect(spinShapeBudgetOf(modal.recorded, modal.bar.analysisId, modal.mesh)).toBe(SPIN_SHAPES_BUDGET_BYTES);
      expect(spinShapeBudgetOf(modal.recorded, 'ghost', modal.mesh)).toBeUndefined();
    });

    it('above the budget the spun steps write nothing and the deck says so', () => {
      const small = spinMacSample(ctxOf(modal.mesh));
      const modesNeeded = Math.ceil(SPIN_SHAPES_BUDGET_BYTES / ((small?.count ?? 1) * 2 * 50)) + 1;
      const doc = withCase({ modes: modesNeeded });
      expect(spinMacSample(ctxOf(modal.mesh, doc))).toBeNull();
      const written = writeInp(doc, modal.bar.analysisId, modal.mesh);
      if (!('text' in written)) throw new Error(JSON.stringify(written));
      expect(written.text.match(/^\*NODE FILE, FREQUENCY=0$/gm)).toHaveLength(4);
      expect(written.text).not.toContain('NSPINMAC');
      expect(written.text).toContain('spun mode shapes are not written');
    });
  });
});
