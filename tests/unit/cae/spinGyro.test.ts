/**
 * Gyroscopic spin sweep (14 FLL-D34): the `gyroscopic` option of set_modal_spin_sweep, the CORIOLIS steps of the deck, the complex-frequency `.dat` table, the whirl sense read from the `PDISP` sets,
 * the forward / backward whirl modes of the report and the whirl lines of check_rotor_resonance. The CalculiX numbers in the fixtures are the ones measured on ccx 2.21 (server/tests/feaSpinSweepGyro.test.ts
 * compares the whole chain with the overhung-disk closed form).
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { writeInp } from '@cae/decks/inpWriter';
import { spinSweepErrors } from '@cae/model/validateSpinSweep';
import { DAT_TITLES, parseDat } from '@cae/results/datReader';
import { eigenReport } from '@cae/results/eigenReport';
import { splitSpinResults, WHIRL_PURITY_MIN } from '@cae/results/spinModes';
import { whirlLines } from '@cae/flightLoads/whirlLines';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { eigenCase, gyroModalDat, modalDat } from './eigenFixtures';
import { mustRun } from './deckFixtures';

type Steps = FeResultsArtifact['steps'];

describe('set_modal_spin_sweep gyroscopic', () => {
  const modal = eigenCase({ type: 'modal' });
  const analysisId = modal.bar.analysisId;
  const sweep = (patch: Record<string, unknown>, doc: CadDocument = modal.recorded): ReturnType<typeof execute> =>
    execute(doc, 'set_modal_spin_sweep', { analysisId, axis: [0, 0, 1], point: [0, 0, 0], rpm: [600, 1200], ...patch });

  it('stores gyroscopic true, changes the input hash, and the summary says so; false is not stored', () => {
    const plain = sweep({});
    const gyro = sweep({ gyroscopic: true });
    expect(gyro.document.analysis?.cases[analysisId]?.spinSweep).toEqual({
      axis: [0, 0, 1],
      point: [0, 0, 0],
      rpm: [600, 1200],
      gyroscopic: true,
    });
    expect(gyro.summary).toContain('Gyroscopic: forward / backward whirl');
    expect(plain.summary).toContain('No gyroscopic splitting');
    expect(sweep({ gyroscopic: false }).document.analysis?.cases[analysisId]?.spinSweep).toEqual(
      plain.document.analysis?.cases[analysisId]?.spinSweep,
    );
    const hash = (result: ReturnType<typeof execute>): string => analysisInputHash(result.document, analysisId, 'full');
    expect(hash(gyro)).not.toBe(hash(plain));
  });

  it('is pure, and a frequency band with gyroscopic is refused (FLL_SPIN_GYRO_BAND) in the command and the deck; the band alone is accepted', () => {
    expectPure(modal.recorded, () => sweep({ gyroscopic: true }));
    const stored = modal.recorded.analysis?.cases[analysisId];
    if (stored === undefined || modal.recorded.analysis === undefined) throw new Error('no case');
    const banded: CadDocument = {
      ...modal.recorded,
      analysis: {
        ...modal.recorded.analysis,
        cases: { ...modal.recorded.analysis.cases, [analysisId]: { ...stored, frequencyRangeHz: { max: 900 } } },
      },
    };
    const refused = sweep({ gyroscopic: true }, banded);
    expect(refused.error?.code).toBe('FLL_SPIN_GYRO_BAND');
    expect(refused.error?.remediation).toContain('without frequencyRangeHz');
    expectNoOp(refused, banded);
    expect(sweep({}, banded).error).toBeUndefined();
    const solved = eigenCase({ type: 'modal', spinRpm: [600], spinGyroscopic: true });
    const carried = solved.recorded.analysis?.cases[analysisId];
    if (carried === undefined || solved.recorded.analysis === undefined) throw new Error('no case');
    const written = writeInp(
      {
        ...solved.recorded,
        analysis: { ...solved.recorded.analysis, cases: { [analysisId]: { ...carried, frequencyRangeHz: { max: 900 } } } },
      },
      analysisId,
      solved.mesh,
    );
    expect('code' in written && written.code).toBe('FLL_SPIN_GYRO_BAND');
  });

  it('a stored non-boolean gyroscopic, or one with a band, is named on load', () => {
    const base = { type: 'modal', spinSweep: { axis: [0, 0, 1], point: [0, 0, 0], rpm: [100] } };
    expect(spinSweepErrors({ ...base, spinSweep: { ...base.spinSweep, gyroscopic: true } }, 'case')).toEqual([]);
    expect(spinSweepErrors({ ...base, spinSweep: { ...base.spinSweep, gyroscopic: 'yes' } }, 'case')).toEqual([
      'case: spinSweep.gyroscopic must be true or false',
    ]);
    expect(
      spinSweepErrors({ ...base, frequencyRangeHz: { max: 5 }, spinSweep: { ...base.spinSweep, gyroscopic: true } }, 'case')[0],
    ).toContain('gyroscopic spinSweep cannot be combined with frequencyRangeHz');
  });
});

describe('gyroscopic spin sweep deck', () => {
  const deckOf = (gyroscopic: boolean, modes?: number): { text: string } | { code: string } => {
    const modal = eigenCase({ type: 'modal', spinRpm: [600, 1200], spinGyroscopic: gyroscopic });
    const stored = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (stored === undefined || modal.recorded.analysis === undefined) throw new Error('no case');
    const doc = {
      ...modal.recorded,
      analysis: { ...modal.recorded.analysis, cases: { [stored.id]: { ...stored, ...(modes === undefined ? {} : { modes }) } } },
    };
    const written = writeInp(doc, modal.bar.analysisId, modal.mesh);
    return 'text' in written ? { text: written.text } : { code: written.code };
  };

  it('stores the perturbation eigenmodes and adds a PERTURBATION *COMPLEX FREQUENCY, CORIOLIS step with the same mode count and PU output per speed', () => {
    const written = deckOf(true);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    const steps = written.text.slice(written.text.indexOf('** modal analysis, unspun'));
    expect(steps.match(/^\*FREQUENCY, STORAGE=YES$/gm)).toHaveLength(2);
    expect(steps.match(/^\*FREQUENCY$/gm)).toHaveLength(1);
    expect(steps.match(/^\*COMPLEX FREQUENCY, CORIOLIS\n6\n\*NODE FILE, NSET=NSPINMAC\nPU\n\*END STEP$/gm)).toHaveLength(2);
    expect(steps.match(/^\*STEP, PERTURBATION$/gm)).toHaveLength(4);
    // the complex step follows its own perturbation frequency step, not the next static one
    expect(steps.indexOf('*COMPLEX FREQUENCY')).toBeGreaterThan(steps.indexOf('*FREQUENCY, STORAGE=YES'));
  });

  it('extraction margin (FLL-D38): a gyroscopic sweep asks `modes` everywhere (a margin makes ccx drop the lowest forward whirl, measured); a plain sweep asks modes + 2 on the perturbation steps only', () => {
    const gyro = deckOf(true);
    const plain = deckOf(false);
    if (!('text' in gyro) || !('text' in plain)) throw new Error(JSON.stringify([gyro, plain]));
    expect(gyro.text.match(/^\*FREQUENCY(, STORAGE=YES)?\n(\d+)$/gm)).toEqual([
      '*FREQUENCY\n6',
      '*FREQUENCY, STORAGE=YES\n6',
      '*FREQUENCY, STORAGE=YES\n6',
    ]);
    expect(plain.text.match(/^\*FREQUENCY\n(\d+)$/gm)).toEqual(['*FREQUENCY\n6', '*FREQUENCY\n8', '*FREQUENCY\n8']);
  });

  it('a sweep without gyroscopic has no storage and no CORIOLIS step', () => {
    const written = deckOf(false);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    expect(written.text).not.toContain('STORAGE=YES');
    expect(written.text).not.toContain('COMPLEX FREQUENCY');
  });

  it('refuses a sweep whose spun shapes (with the whirl shapes) exceed the budget: the sense of a whirl needs them (FLL_SPIN_GYRO_SHAPES)', () => {
    expect(deckOf(true, 4_000_000)).toMatchObject({ code: 'FLL_SPIN_GYRO_SHAPES' });
    expect(deckOf(false, 4_000_000)).toMatchObject({ text: expect.stringContaining('spun mode shapes are not written') });
  });
});

describe('CORIOLIS table of the .dat', () => {
  it('is stored under its own title with four columns and is not counted as an eigenvalue table', () => {
    const dat = parseDat(gyroModalDat([100, 100], [{ perturbation: [92, 92], coriolis: [42, 142] }]));
    const titles = dat.tables.map((table) => table.title);
    expect(titles.filter((title) => title.startsWith('eigenvalues'))).toHaveLength(2);
    const complex = dat.tables.find((table) => table.title === DAT_TITLES.coriolis);
    expect(complex?.rows.map((row) => row[2])).toEqual([42, 142]);
    expect(complex?.rows[0]).toHaveLength(4);
  });

  it('keeps the eigenvalue table of a plain step (five columns) under its own title', () => {
    const dat = parseDat(modalDat([100, 200]));
    expect(dat.tables.map((table) => table.title)).toEqual([expect.stringMatching(/^eigenvalues/)]);
    expect(dat.tables[0]?.rows[0]).toHaveLength(5);
  });
});

describe('whirl sense from the PDISP sets', () => {
  const field = (nodes: readonly (readonly number[])[]): Steps[number]['fields'] => ({
    PDISP: {
      components: ['MAG1', 'MAG2', 'MAG3', 'PHA1', 'PHA2', 'PHA3'],
      values: Object.fromEntries(nodes.map((values, index) => [String(index + 1), [...values]])),
    },
  });
  const disp = (value: number): Steps[number] => ({
    step: 1,
    time: 1,
    fields: { DISP: { components: ['D1', 'D2', 'D3'], values: { '1': [value, 0, 0], '2': [0, value, 0] } } },
  });
  const spunStep = (step: number): Steps[number] => ({ ...disp(1), step });
  const complexStep = (step: number, sets: readonly Steps[number]['fields'][]): Steps => sets.map((fields) => ({ step, time: 1, fields }));
  const stepsOf = (sets: readonly Steps[number]['fields'][]): Steps => [disp(1), spunStep(2), ...complexStep(3, sets)];
  // magnitude 1 in x and y; Ux at phase 90, Uy at 0 turns counter-clockwise about +z (ccx convention x = Re(U e^(i w t)))
  const ccw = [1, 1, 0, 90, 0, 0];
  const cw = [1, 1, 0, 0, 90, 0];

  it('reads +1 for a counter-clockwise orbit, -1 for a clockwise one about the axis, and flips with the axis; purity 1 for a circle', () => {
    const steps = stepsOf([field([ccw, ccw]), field([cw, cw])]);
    const up = splitSpinResults(steps, 1, [0, 0, 5]);
    expect(up.spinWhirl).toEqual([
      [
        { s: 1, purity: 1 },
        { s: -1, purity: 1 },
      ],
    ]);
    expect(splitSpinResults(steps, 1, [0, 0, -1]).spinWhirl?.[0]?.map((whirl) => whirl.s)).toEqual([-1, 1]);
    expect(up.steps).toHaveLength(1);
    expect(up.spinMac).toHaveLength(1);
  });

  it('a linear (standing) orbit, an axial mode and a torsion-like in-phase mode have no whirl: purity below the limit, s 0', () => {
    const standing = [1, 1, 0, 30, 30, 0];
    const axial = [0, 0, 1, 0, 0, 40];
    const torsion = [1, 1, 0, 0, 0, 0];
    const split = splitSpinResults(stepsOf([field([standing, standing]), field([axial, axial]), field([torsion, torsion])]), 1, [0, 0, 1]);
    expect(split.spinWhirl?.[0]?.map((whirl) => whirl.s)).toEqual([0, 0, 0]);
    expect(split.spinWhirl?.[0]?.every((whirl) => whirl.purity < WHIRL_PURITY_MIN)).toBe(true);
  });

  it('an elongated orbit keeps its sense while its purity falls: ratio 1:0.5 gives 2ab/(a^2+b^2) = 0.8, ratio 1:0.2 gives 0.385, below the limit: no whirl', () => {
    expect(splitSpinResults(stepsOf([field([[1, 0.5, 0, 90, 0, 0]])]), 1, [0, 0, 1]).spinWhirl?.[0]?.[0]).toEqual({ s: 1, purity: 0.8 });
    expect(splitSpinResults(stepsOf([field([[1, 0.2, 0, 90, 0, 0]])]), 1, [0, 0, 1]).spinWhirl?.[0]?.[0]).toEqual({
      s: 0,
      purity: 0.384615,
    });
  });

  it('a whirl on a tilted axis uses the component about it: the same orbit about +x reads the sense of x', () => {
    const aboutX = [0, 1, 1, 0, 0, -90];
    expect(splitSpinResults(stepsOf([field([aboutX])]), 1, [1, 0, 0]).spinWhirl?.[0]?.[0]?.s).toBe(1);
    expect(splitSpinResults(stepsOf([field([aboutX])]), 1, [-1, 0, 0]).spinWhirl?.[0]?.[0]?.s).toBe(-1);
  });

  it('without an axis the later steps are the spun modal steps only (no whirl); a set without PDISP, or a wrong step count, gives no whirl', () => {
    expect(splitSpinResults([disp(1), spunStep(2)], 1).spinWhirl).toBeUndefined();
    const lacking = splitSpinResults([disp(1), spunStep(2), ...complexStep(3, [{}])], 1, [0, 0, 1]);
    expect(lacking.spinWhirl).toBeUndefined();
    expect(lacking.spinMac).toHaveLength(1);
    expect(splitSpinResults([disp(1), spunStep(2)], 1, [0, 0, 1]).spinMac).toBeUndefined();
    expect(splitSpinResults(stepsOf([field([ccw])]), 1, [0, 0, 0]).spinWhirl).toBeUndefined();
  });
});

// measured on ccx 2.21 (a rigid block on a shaft at 3000 rpm = 50 Hz): rotating-frame 97.155 / 196.955 Hz, the co-rotating one first
const SPEEDS = [1200, 2400, 3600];
const UNSPUN = [100, 100, 400];
const INERTIAL = [
  { forward: 105, backward: 95 },
  { forward: 112, backward: 88 },
  { forward: 120, backward: 80 },
];
const rotatingOf = (rpm: number, forward: number, backward: number): number[] => [forward - rpm / 60, backward + rpm / 60, 400];
const GYRO_DAT = gyroModalDat(
  UNSPUN,
  SPEEDS.map((rpm, index) => ({
    perturbation: [100, 100, 400],
    coriolis: rotatingOf(rpm, INERTIAL[index]?.forward ?? 0, INERTIAL[index]?.backward ?? 0).sort((a, b) => a - b),
  })),
);
const SENSES: NonNullable<FeResultsArtifact['spinWhirl']> = SPEEDS.map(() => [
  { s: 1, purity: 1 },
  { s: -1, purity: 1 },
  { s: 0, purity: 0 },
]);

describe('whirl modes of the report', () => {
  const report = (options: { dat?: string; spinWhirl?: FeResultsArtifact['spinWhirl'] } = {}): ReturnType<typeof eigenReport> => {
    const modal = eigenCase({
      type: 'modal',
      spinRpm: SPEEDS,
      spinGyroscopic: true,
      dat: options.dat ?? GYRO_DAT,
      spinWhirl: options.spinWhirl ?? SENSES,
    });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no results');
    return eigenReport(analysis, modal.results);
  };
  const spinOf = (result: ReturnType<typeof eigenReport>): NonNullable<NonNullable<Extract<typeof result, { kind: 'modal' }>>['spin']> => {
    if (result === null || result.kind !== 'modal' || result.spin === undefined) throw new Error('no spin');
    return result.spin;
  };

  it('converts the rotating-frame frequencies to the inertial frame: co-rotating at f + spin (forward), counter-rotating at |spin - f| (backward), no whirl unchanged', () => {
    const spin = spinOf(report());
    expect(spin[0]?.whirl).toBeUndefined();
    const at1200 = spin[1]?.whirl ?? [];
    expect(at1200.map((mode) => mode.sense)).toEqual(['forward', 'backward', 'none']);
    expect(at1200[0]?.rotatingHz).toBe(85);
    expect(at1200[0]?.inertialHz).toBeCloseTo(105, 9);
    expect(at1200[1]?.inertialHz).toBeCloseTo(95, 9);
    expect(at1200[2]).toMatchObject({ rotatingHz: 400, inertialHz: 400, sense: 'none' });
    expect(spin[3]?.whirl?.map((mode) => Number(mode.inertialHz.toFixed(6)))).toEqual([120, 80, 400]);
    const result = report();
    expect(result !== null && result.kind === 'modal' && result.whirlTolerances).toMatchObject({
      purityMin: WHIRL_PURITY_MIN,
      defaulted: true,
    });
  });

  it('a counter-rotating mode slower than the spin is seen as FORWARD whirl at spin - f (6000 rpm = 100 Hz of spin, inside the perturbation range widened by 2 x spin)', () => {
    const slow = gyroModalDat(UNSPUN, [{ perturbation: [100, 100, 400], coriolis: [10, 120, 400] }]);
    const modal = eigenCase({
      type: 'modal',
      spinRpm: [6000],
      spinGyroscopic: true,
      dat: slow,
      spinWhirl: [
        [
          { s: -1, purity: 1 },
          { s: 1, purity: 1 },
          { s: 0, purity: 0 },
        ],
      ],
    });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no results');
    const found = spinOf(eigenReport(analysis, modal.results))[1]?.whirl ?? [];
    expect(found[0]).toMatchObject({ sense: 'forward' });
    expect(found[0]?.inertialHz).toBeCloseTo(90, 9);
  });

  it('names why a speed has no whirl: results without senses, an unstable spun structure, a complex mode ccx missed', () => {
    const noSenses = spinOf(report({ spinWhirl: [] }));
    expect(noSenses[1]?.whirlProblem).toContain('no CORIOLIS result of 1200 rpm');
    const buckled = eigenCase({
      type: 'modal',
      spinRpm: [1200],
      spinGyroscopic: true,
      dat: gyroModalDat(UNSPUN, [{ perturbation: [100, 100, 400], coriolis: [85, 115, 400] }]),
      spinWhirl: [SENSES[0] ?? []],
    });
    const buckledCase = buckled.recorded.analysis?.cases[buckled.bar.analysisId];
    if (buckledCase === undefined || buckled.results === null || buckled.results.dat === undefined) throw new Error('no results');
    // centrifugal buckling: the third perturbation eigenvalue of the speed is negative (ccx prints frequency 0 and the imaginary part)
    const tables = buckled.results.dat.tables.map((table, index) =>
      index === 1 ? { ...table, rows: table.rows.map((line, at) => (at === 2 ? [line[0] ?? 3, -1e4, 0, 0, 100] : line)) } : table,
    );
    expect(spinOf(eigenReport(buckledCase, { ...buckled.results, dat: { tables } }))[1]?.whirlProblem).toContain('unstable');
    const missed = gyroModalDat(UNSPUN, [{ perturbation: [100, 100, 400], coriolis: [85, 115] }]);
    const modal = eigenCase({
      type: 'modal',
      spinRpm: [1200],
      spinGyroscopic: true,
      dat: missed,
      spinWhirl: [
        [
          { s: 1, purity: 1 },
          { s: -1, purity: 1 },
        ],
      ],
    });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no results');
    expect(spinOf(eigenReport(analysis, modal.results))[1]?.whirlProblem).toContain('2 complex mode(s) at 1200 rpm for 3 requested');
    // FLL-D38 guard: a spurious 72 kHz row that stands in for a dropped one gives the right count but is outside the perturbation range + 2 x spin
    const spurious = eigenCase({
      type: 'modal',
      spinRpm: [1200],
      spinGyroscopic: true,
      dat: gyroModalDat(UNSPUN, [{ perturbation: [100, 100, 400], coriolis: [115, 400, 72401.5] }]),
      spinWhirl: [SENSES[0] ?? []],
    });
    const spuriousCase = spurious.recorded.analysis?.cases[spurious.bar.analysisId];
    if (spuriousCase === undefined || spurious.results === null) throw new Error('no results');
    const refused = spinOf(eigenReport(spuriousCase, spurious.results))[1]?.whirlProblem;
    expect(refused).toContain('3 complex mode(s) at 1200 rpm for 3 requested (1 outside');
    expect(refused).toContain('dropped as spurious');
    const shapes = spinOf(report({ spinWhirl: SENSES.map((list) => list.slice(0, 2)) }));
    expect(shapes[1]?.whirlProblem).toContain('hold 2 mode(s) for 3 complex frequencies');
  });
});

describe('whirl lines', () => {
  const lines = (whirl: Parameters<typeof whirlLines>[0], dat = GYRO_DAT): ReturnType<typeof whirlLines> => {
    const modal = eigenCase({ type: 'modal', spinRpm: SPEEDS, spinGyroscopic: true, dat, spinWhirl: SENSES });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no results');
    const eigen = eigenReport(analysis, modal.results);
    if (eigen === null || eigen.kind !== 'modal') throw new Error('no eigen');
    return whirlLines(whirl ?? analysis.spinSweep, eigen);
  };

  it('are the n-th lowest inertial frequency of each kind at every swept speed, starting at the first swept speed', () => {
    const found = lines(undefined);
    if (typeof found === 'string' || found === null) throw new Error(String(found));
    expect(found.map((line) => `${line.kind}${line.rank}`)).toEqual(['forward1', 'backward1', 'none1']);
    expect(found[0]?.curve).toEqual({ rpm: SPEEDS, hz: [105, 112, 120].map((hz) => expect.closeTo(hz, 9)) });
    expect(found[1]?.curve.hz.map((hz) => Math.round(hz))).toEqual([95, 88, 80]);
  });

  it('is null without a gyroscopic sweep, and text when a speed has no whirl', () => {
    expect(whirlLines({ axis: [0, 0, 1], point: [0, 0, 0], rpm: [1] }, { kind: 'modal' } as never)).toBeNull();
    expect(whirlLines(undefined, { kind: 'modal' } as never)).toBeNull();
    expect(whirlLines({ axis: [0, 0, 1], point: [0, 0, 0], rpm: [1], gyroscopic: true }, { kind: 'modal', spin: [] } as never)).toContain(
      'no swept speed',
    );
  });
});

describe('check_rotor_resonance on a gyroscopic sweep', () => {
  interface Row {
    harmonic: number;
    mode: number;
    whirl?: string;
    frame?: string;
    source?: string;
    frequencyHz: number;
    note?: string;
    crossingRpm: number | null;
    crossingsRpm?: number[];
    minMarginPct: number | null;
    status: string;
    reason: string | null;
  }
  interface Data {
    rows: Row[];
    svg: string | null;
    warnings: { code: string; message: string; remediation: string }[];
    reviewRequired: boolean;
    status: string;
    whirl: {
      axisymmetricRotor: boolean;
      lines: { kind: string; rank: number; rpm: number[]; hz: number[] }[];
      unavailable: string | null;
      backwardRule: string;
      frame: string;
    } | null;
  }
  const setup = (
    spinWhirl: FeResultsArtifact['spinWhirl'] = SENSES,
    fixture: { dat: string; speeds: readonly number[] } = { dat: GYRO_DAT, speeds: SPEEDS },
  ): { doc: CadDocument; ctx: ReturnType<typeof eigenCase>['ctx']; analysisId: string } => {
    const modal = eigenCase({ type: 'modal', spinRpm: fixture.speeds, spinGyroscopic: true, dat: fixture.dat, spinWhirl });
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
    return { doc, ctx: modal.ctx, analysisId: modal.bar.analysisId };
  };
  const check = (
    params: Record<string, unknown>,
    spinWhirl?: FeResultsArtifact['spinWhirl'],
    fixture?: { dat: string; speeds: readonly number[] },
  ): { data: Data; doc: CadDocument } => {
    const { doc, ctx, analysisId } = setup(spinWhirl, fixture);
    const result = execute(doc, 'check_rotor_resonance', { analysisId, rotors: ['r1'], ...params }, ctx);
    expect(result.error, result.summary).toBeUndefined();
    return { data: result.data as Data, doc };
  };
  const rowOf = (data: Data, harmonic: number, whirl: string): Row => {
    const found = data.rows.find((entry) => entry.harmonic === harmonic && entry.whirl === whirl && entry.mode === 1);
    if (found === undefined) throw new Error(`no row ${harmonic}P ${whirl}`);
    return found;
  };

  it('crosses each whirl line with the roots of f(rpm) - k rpm / 60: 3P meets forward whirl at 2218.9 rpm and backward whirl at 1826.9 rpm', () => {
    const { data } = check({ rpmBand: [1200, 3600], harmonics: [3], plot: false, axisymmetricRotor: true });
    expect(data.rows.filter((row) => row.frame === 'inertial').map((row) => `${row.whirl}${row.mode}`)).toEqual([
      'forward1',
      'backward1',
      'none1',
    ]);
    expect(data.rows.filter((row) => row.frame === 'rotating').map((row) => row.whirl)).toEqual([undefined, undefined, undefined]);
    expect(data.whirl?.axisymmetricRotor).toBe(true);
    expect(rowOf(data, 3, 'forward').crossingRpm).toBeCloseTo(1200 + (1200 * 45) / 53, 6);
    expect(rowOf(data, 3, 'backward').crossingRpm).toBeCloseTo(1200 + (1200 * 35) / 67, 6);
    expect(rowOf(data, 3, 'none').crossingRpm).toBeNull();
    expect(rowOf(data, 3, 'backward').note).toContain('forward whirl only');
    expect(rowOf(data, 3, 'forward').note).toBeUndefined();
    expect(data.whirl?.frame).toContain('inertial');
    expect(data.whirl?.lines).toHaveLength(3);
    expect(data.whirl?.backwardRule).toContain('unbalance');
  });

  it('draws forward, backward and non-whirling lines in their colours and legend, from the first swept speed', () => {
    const { data } = check({ rpmBand: [1200, 3600], harmonics: [3], axisymmetricRotor: true });
    expect(data.svg).toContain('forward whirl 1 (inertial frame)');
    expect(data.svg).toContain('backward whirl 1 (inertial frame)');
    expect(data.svg).toContain('stroke="#c0392b"');
    expect(data.svg).toContain('stroke="#2c6fbb"');
  });

  it('a band that starts below the first swept speed is not covered (unknown with the reason, never extrapolated); a failing covered margin still fails', () => {
    const { data } = check({
      rpmBand: [600, 3600],
      harmonics: [3],
      marginThresholdPct: 5,
      marginSource: 'test requirement',
      axisymmetricRotor: true,
    });
    expect(rowOf(data, 3, 'forward')).toMatchObject({ status: 'fail', crossingRpm: expect.any(Number) });
    const none = rowOf(data, 3, 'none');
    expect(none.status).toBe('unknown');
    expect(none.reason).toContain('below the first speed of this line (1200 rpm)');
  });

  it('without whirl results there are no inertial rows, the rotating-frame rows are unchanged, and FLL_SPIN_WHIRL_UNAVAILABLE asks for a review', () => {
    const { data } = check({ rpmBand: [1200, 3600], harmonics: [3], marginThresholdPct: 5, marginSource: 'test requirement' }, []);
    expect(data.warnings.map((warning) => warning.code)).toContain('FLL_SPIN_WHIRL_UNAVAILABLE');
    expect(data.warnings.find((warning) => warning.code === 'FLL_SPIN_WHIRL_UNAVAILABLE')?.remediation).toContain(
      'below the first bending frequency',
    );
    expect(data.reviewRequired).toBe(true);
    expect(data.whirl?.unavailable).toContain('no CORIOLIS result');
    expect(data.rows.every((row) => row.whirl === undefined && row.frame === 'rotating' && row.source === 'perturbation')).toBe(true);
    expect(data.rows.every((row) => row.status === 'unknown' || row.status === 'fail')).toBe(true);
    expect(data.rows.some((row) => row.reason?.includes('no Coriolis term'))).toBe(true);
  });

  it('the rotating-frame rows are judged on the CORIOLIS frequencies (source coriolis): 2P meets the 85 / 72 / 60 Hz line at 2218.9 rpm, a fail, and the perturbation 100 Hz line is not used', () => {
    const { data } = check({ rpmBand: [1200, 3600], harmonics: [2], marginThresholdPct: 5, marginSource: 'test requirement' });
    const rotating = data.rows.filter((row) => row.frame === 'rotating');
    expect(rotating.map((row) => row.source)).toEqual(['coriolis', 'coriolis', 'coriolis']);
    expect(rotating[0]).toMatchObject({ status: 'fail', minMarginPct: 0 });
    expect(rotating[0]?.crossingRpm).toBeCloseTo(1200 + (1200 * 45) / 53, 6);
    expect(rotating[0]?.frequencyHz).toBe(100); // the line starts at the unspun frequency (rpm 0)
    expect(data.status).toBe('fail');
    expect(data.svg).toContain('rotating-frame mode 1 (CORIOLIS)');
  });

  // the point mass of FLL-D35 at 50 Hz spin: perturbation 138.33 Hz (what the old rows compared), CORIOLIS 97.155 / 196.955 Hz (what ccx 2.21 printed)
  const POINT_MASS = {
    speeds: [2400, 3000, 3600],
    dat: gyroModalDat(
      [147.05, 147.05],
      [
        { perturbation: [141.5, 141.5], coriolis: [107.155, 187.155] },
        { perturbation: [138.33, 138.33], coriolis: [97.155, 196.955] },
        { perturbation: [134.3, 134.3], coriolis: [87.155, 207.155] },
      ],
    ),
  } as const;
  const POINT_SENSES: NonNullable<FeResultsArtifact['spinWhirl']> = POINT_MASS.speeds.map(() => [
    { s: 1, purity: 1 },
    { s: -1, purity: 1 },
  ]);

  it('point mass at 3000 rpm: 2P = 100 Hz against the CORIOLIS 97.155 Hz is a fail at a 5 % requirement, although the perturbation 138.33 Hz would read a 38 % pass', () => {
    const { data } = check(
      { rpmBand: [2400, 3600], harmonics: [2], operatingRpm: [3000], marginThresholdPct: 5, marginSource: 'test requirement' },
      POINT_SENSES,
      POINT_MASS,
    );
    const first = data.rows.find((row) => row.frame === 'rotating' && row.mode === 1);
    expect(first).toMatchObject({ source: 'coriolis', status: 'fail', minMarginPct: 0 });
    expect(first?.frequencyHz).toBe(147.05); // the line starts at the unspun frequency (rpm 0)
    const atOperating = (first as unknown as { atOperating: { marginPct: number }[] }).atOperating[0]?.marginPct ?? 0;
    expect(atOperating).toBeCloseTo((Math.abs(97.155 - 100) / 100) * 100, 9);
    expect((Math.abs(138.33 - 100) / 100) * 100).toBeGreaterThan(30);
    expect(data.status).toBe('fail');
  });

  it('the rotating-frame lines start at the unspun table (spin 0: no Coriolis, no spin softening), so a band from 0 is covered; the inertial whirl lines are not extended there', () => {
    const { data } = check({ rpmBand: [0, 3600], harmonics: [2], axisymmetricRotor: true });
    const rotating = data.rows.filter((row) => row.frame === 'rotating');
    expect(rotating).toHaveLength(3);
    expect(rotating.every((row) => row.reason === null || !String(row.reason).includes('below the first speed'))).toBe(true);
    expect(rotating[0]?.minMarginPct).toBe(0);
    const inertial = data.rows.filter((row) => row.frame === 'inertial');
    expect(inertial.every((row) => row.status === 'unknown')).toBe(true);
    expect(data.whirl?.lines.every((line) => line.rpm[0] === 1200)).toBe(true);
  });

  it('the inertial whirl rows are unknown, with the reason, unless the caller states the rotor is axisymmetric; the SVG then has no whirl lines', () => {
    const { data } = check({ rpmBand: [1200, 3600], harmonics: [3], marginThresholdPct: 5, marginSource: 'test requirement' });
    const inertial = data.rows.filter((row) => row.frame === 'inertial');
    expect(inertial).toHaveLength(3);
    for (const row of inertial) {
      expect(row.status).toBe('unknown');
      expect(row.reason).toContain('axisymmetricRotor true');
    }
    expect(inertial[0]?.crossingRpm).toBeCloseTo(1200 + (1200 * 45) / 53, 6);
    expect(data.whirl?.axisymmetricRotor).toBe(false);
    expect(data.svg).not.toContain('whirl 1');
    const stated = check({
      rpmBand: [1200, 3600],
      harmonics: [3],
      marginThresholdPct: 5,
      marginSource: 'test requirement',
      axisymmetricRotor: true,
    });
    expect(stated.data.rows.filter((row) => row.frame === 'inertial').every((row) => row.status !== 'unknown' || row.reason !== null)).toBe(
      true,
    );
    expect(rowOf(stated.data, 3, 'forward').status).toBe('fail');
  });

  it('a sweep that is not gyroscopic has no data.whirl, and the command is pure', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: SPEEDS, dat: GYRO_DAT });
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
    expectPure(doc, () => execute(doc, 'check_rotor_resonance', { analysisId: modal.bar.analysisId, rpmBand: [1200, 3600] }, modal.ctx));
    const result = execute(
      doc,
      'check_rotor_resonance',
      { analysisId: modal.bar.analysisId, rpmBand: [1200, 3600], plot: false },
      modal.ctx,
    );
    expect((result.data as Data).whirl).toBeNull();
    const gyro = setup();
    expectPure(gyro.doc, () =>
      execute(gyro.doc, 'check_rotor_resonance', { analysisId: gyro.analysisId, rpmBand: [1200, 3600] }, gyro.ctx),
    );
  });
});
