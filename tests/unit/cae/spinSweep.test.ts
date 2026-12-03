/**
 * 14 FLL-D25: speed-dependent modal frequencies. set_modal_spin_sweep (set-up, refusals, hash, load validation), the sweep deck (CENTRIF static + PERTURBATION
 * frequency pairs, ccx 2.21 semantics measured in server/tests/feaSpinSweep.test.ts), the per-step eigenvalue tables, and check_rotor_resonance on swept mode lines.
 * Hand oracle of the Campbell part (4 rpm points, mode 1 f = 100, 110, 130, 160 Hz at 0, 1200, 2400, 3600 rpm): 4P is rpm / 15 Hz = 0, 80, 160, 240, so
 * g = f - 4P = 100, 30, -30, -80 and the crossing sits at the midpoint of [1200, 2400]: 1800 rpm, f = 120 Hz = 4 x 1800 / 60 (the unspun line would cross at 1500 rpm).
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { SPIN_SWEEP_MAX_SPEEDS } from '@core/model/spinSweep';
import type { CadDocument } from '@core/model/types';
import { analysisInputHash } from '@cae/hash/inputHash';
import { curveHz, sweepBandMargin, sweepCrossings, type ModeCurve } from '@cae/flightLoads/campbellSweep';
import { analysisErrors } from '@cae/model/validate';
import { spinSweepErrors } from '@cae/model/validateSpinSweep';
import { eigenReport } from '@cae/results/eigenReport';
import { drivenRotors, modeCurves, trackingCautions } from '@cae/flightLoads/sweepData';
import { parseDat } from '@cae/results/datReader';
import { writeInp } from '@cae/decks/inpWriter';
import { writeBdf } from '@cae/decks/bdfWriter';
import { campbellSvg } from '@cae/flightLoads/campbellSvg';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { eigenCase, modalDat, spinModalDat } from './eigenFixtures';
import { beamMeshOf, barDocument as beamBar, supportsAndLoad } from './beamFixtures';
import { mustRun } from './deckFixtures';

const RPM = [1200, 2400, 3600];
const MODE1 = [100, 110, 130, 160];
const MODE2 = [400, 405, 415, 430];
const STEPS = [0, ...RPM].map((_, index) => [MODE1[index] ?? 0, MODE2[index] ?? 0]);
const curve = (hz: readonly number[]): ModeCurve => ({ rpm: [0, ...RPM], hz });

describe('swept mode line arithmetic', () => {
  it('interpolates linearly between the swept speeds and is null outside [0, last]', () => {
    expect(curveHz(curve(MODE1), 0)).toBe(100);
    expect(curveHz(curve(MODE1), 1800)).toBe(120);
    expect(curveHz(curve(MODE1), 3600)).toBe(160);
    expect(curveHz(curve(MODE1), 3601)).toBeNull();
    expect(curveHz(curve(MODE1), -1)).toBeNull();
  });

  it('crossing of 4P with mode 1 is the closed-form root 1800 rpm (the unspun line would give 1500)', () => {
    expect(sweepCrossings(curve(MODE1), 4, 0, 3600)).toEqual([1800]);
    expect(sweepCrossings(curve(MODE1), 4, 2000, 3600)).toEqual([]);
    expect(sweepCrossings(curve(MODE2), 8, 0, 3600)[0]).toBeCloseTo(2400 + (1200 * 95) / 145, 9);
  });

  it('a root exactly at a sweep point is reported once (also a tangent touch, margin 0, and a root at the last speed); a line meeting the harmonic twice gives both roots', () => {
    expect(sweepCrossings({ rpm: [0, 1200, 2400], hz: [10, 40, 100] }, 2, 0, 2400)).toEqual([1200]);
    expect(sweepCrossings({ rpm: [0, 1200, 2400], hz: [10, 30, 100] }, 2, 0, 2400)).toEqual([600, 1600]);
    expect(sweepCrossings({ rpm: [0, 1200, 2400], hz: [10, 40, 90] }, 2, 0, 2400)).toEqual([1200]);
    expect(sweepCrossings({ rpm: [0, 1200, 2400], hz: [10, 20, 80] }, 2, 0, 2400)).toEqual([400, 2400]);
  });

  it('band margin: 0 at a crossing, else the smaller edge value; a band above the last speed is not extrapolated', () => {
    expect(sweepBandMargin(curve(MODE1), 4, 1000, 3000)).toMatchObject({ crossings: [1800], minMarginPct: 0, atRpm: 1800, coverage: null });
    const none = sweepBandMargin(curve(MODE2), 4, 1200, 2400);
    expect(none.crossings).toEqual([]);
    expect(none.atRpm).toBe(2400);
    expect(none.minMarginPct).toBeCloseTo(((415 - 160) / 160) * 100, 9);
    const over = sweepBandMargin(curve(MODE2), 4, 1200, 5000);
    expect(over.coverage).toContain('above the swept range');
    expect(over.atRpm).toBe(3600);
    expect(sweepBandMargin(curve(MODE2), 4, 4000, 5000)).toMatchObject({ minMarginPct: null, atRpm: null });
  });
});

describe('set_modal_spin_sweep', () => {
  const modal = eigenCase({ type: 'modal' });
  const doc = modal.recorded;
  const analysisId = modal.bar.analysisId;
  const sweep = (patch: Record<string, unknown>): ReturnType<typeof execute> =>
    execute(doc, 'set_modal_spin_sweep', { analysisId, axis: [0, 0, 2], point: [1, 2, 3], rpm: [600, 1200], ...patch });
  const caseSweep = (result: ReturnType<typeof execute>): unknown => result.document.analysis?.cases[analysisId]?.spinSweep;

  it('stores the sweep on the case, makes recorded results stale and changes the input hash', () => {
    const result = sweep({});
    expect(result.affected).toEqual([analysisId]);
    expect(caseSweep(result)).toEqual({ axis: [0, 0, 2], point: [1, 2, 3], rpm: [600, 1200] });
    expect(result.summary).toContain('2 speed(s) 600..1200 rpm');
    expect(analysisInputHash(result.document, analysisId, 'full')).not.toBe(analysisInputHash(doc, analysisId, 'full'));
    expect(analysisInputHash(result.document, analysisId, 'mesh')).toBe(analysisInputHash(doc, analysisId, 'mesh'));
  });

  it('the rotor id is provenance: it does not change the input hash, the axis, point and speeds do', () => {
    const hashOf = (result: ReturnType<typeof execute>): string => analysisInputHash(result.document, analysisId, 'full');
    const base = sweep({});
    const named = base.document.analysis?.cases[analysisId];
    if (named?.spinSweep === undefined || base.document.analysis === undefined) throw new Error('no sweep');
    const withRotor = {
      ...base.document,
      analysis: {
        ...base.document.analysis,
        cases: { ...base.document.analysis.cases, [analysisId]: { ...named, spinSweep: { ...named.spinSweep, rotorId: 'r1' } } },
      },
    };
    expect(analysisInputHash(withRotor, analysisId, 'full')).toBe(hashOf(base));
    expect(hashOf(sweep({ rpm: [600, 1300] }))).not.toBe(hashOf(base));
    expect(hashOf(sweep({ axis: [1, 0, 0] }))).not.toBe(hashOf(base));
    expect(hashOf(sweep({ point: [0, 0, 0] }))).not.toBe(hashOf(base));
  });

  it('is pure and clear removes the sweep (the plain modal case again, same hash)', () => {
    expectPure(doc, () => sweep({}));
    const set = sweep({});
    const cleared = execute(set.document, 'set_modal_spin_sweep', { analysisId, clear: true });
    expect(caseSweep(cleared)).toBeUndefined();
    expect(analysisInputHash(cleared.document, analysisId, 'full')).toBe(analysisInputHash(doc, analysisId, 'full'));
  });

  const refusals: [string, Record<string, unknown>, string][] = [
    ['unknown analysis', { analysisId: 'nope' }, 'FEA_ANALYSIS_NOT_FOUND'],
    ['both rotorId and axis', { rotorId: 'r1' }, 'FLL_SPIN_SOURCE'],
    ['neither rotorId nor axis', { axis: undefined, point: undefined }, 'FLL_SPIN_SOURCE'],
    ['axis without point', { point: undefined }, 'FLL_SPIN_AXIS'],
    ['empty rpm', { rpm: [] }, 'FLL_SPIN_RPM'],
    ['missing rpm', { rpm: undefined }, 'FLL_SPIN_RPM'],
    ['zero rpm', { rpm: [0, 100] }, 'FLL_SPIN_RPM'],
    ['negative rpm', { rpm: [-5, 100] }, 'FLL_SPIN_RPM'],
    ['non-increasing rpm', { rpm: [100, 100] }, 'FLL_SPIN_RPM'],
    ['decreasing rpm', { rpm: [200, 100] }, 'FLL_SPIN_RPM'],
    ['too many speeds', { rpm: Array.from({ length: SPIN_SWEEP_MAX_SPEEDS + 1 }, (_, index) => index + 1) }, 'FLL_SPIN_TOO_MANY'],
    ['zero axis', { axis: [0, 0, 0] }, 'FLL_SPIN_AXIS'],
    ['short axis', { axis: [1, 0] }, 'FLL_SPIN_AXIS'],
  ];
  for (const [name, patch, code] of refusals)
    it(`refuses ${name} with ${code} and leaves the document unchanged`, () => {
      const result = sweep(patch);
      expectNoOp(result, doc);
      expect(result.error?.code).toBe(code);
      expect(result.error?.remediation).not.toBe('see the command description');
    });

  it('accepts exactly the speed cap', () => {
    const rpm = Array.from({ length: SPIN_SWEEP_MAX_SPEEDS }, (_, index) => (index + 1) * 100);
    expect((caseSweep(sweep({ rpm })) as { rpm: number[] }).rpm).toHaveLength(SPIN_SWEEP_MAX_SPEEDS);
  });

  it('refuses a non-modal analysis (FLL_NOT_MODAL)', () => {
    const buckling = eigenCase({ type: 'buckling' });
    const result = execute(buckling.recorded, 'set_modal_spin_sweep', {
      analysisId: buckling.bar.analysisId,
      axis: [0, 0, 1],
      point: [0, 0, 0],
      rpm: [100],
    });
    expectNoOp(result, buckling.recorded);
    expect(result.error?.code).toBe('FLL_NOT_MODAL');
  });

  describe('from a flight-model rotor', () => {
    const withRotor = (): CadDocument => {
      let next = mustRun(doc, 'add_rigid_body', {
        entityIds: [modal.bar.boxId],
        id: 'frame',
        massKg: 1,
        inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
      });
      next = mustRun(next, 'add_rotor', {
        id: 'r1',
        body: 'frame',
        hub: [180, -180, 5],
        axis: [0, 0, 1],
        spin: 'ccw',
        diameter: 0.254,
        thrustCoefficient: 0.1,
        powerCoefficient: 0.05,
        source: 'test',
        rpm: 3000,
      });
      return next;
    };

    it('reads the thrust axis through the hub of the rotor and records its id', () => {
      const result = execute(withRotor(), 'set_modal_spin_sweep', { analysisId, rotorId: 'r1', rpm: [600] }, modal.ctx);
      expect(result.document.analysis?.cases[analysisId]?.spinSweep).toEqual({
        axis: [0, 0, 1],
        point: [180, -180, 5],
        rotorId: 'r1',
        rpm: [600],
      });
    });

    it('refuses an unknown rotor, and any rotor without the flight plugin context', () => {
      const unknown = execute(withRotor(), 'set_modal_spin_sweep', { analysisId, rotorId: 'ghost', rpm: [600] }, modal.ctx);
      expect(unknown.error?.code).toBe('FLL_SPIN_ROTOR_UNKNOWN');
      expect(unknown.affected).toEqual([]);
      const bare = execute(doc, 'set_modal_spin_sweep', { analysisId, rotorId: 'r1', rpm: [600] });
      expect(bare.error?.code).toBe('FLL_SPIN_ROTOR_UNKNOWN');
    });
  });
});

describe('spin sweep validation on load', () => {
  const where = 'analysis.cases.x';
  const good = { axis: [0, 0, 1], point: [0, 0, 0], rpm: [100, 200] };
  const errors = (spinSweep: unknown, type = 'modal'): string => spinSweepErrors({ type, spinSweep }, where).join('|');

  it('accepts a well formed sweep and absence', () => {
    expect(errors(good)).toBe('');
    expect(errors({ ...good, rotorId: 'r1' })).toBe('');
    expect(spinSweepErrors({ type: 'modal' }, where)).toEqual([]);
  });

  it('names every malformed field', () => {
    expect(errors(5)).toContain('spinSweep must be a record');
    expect(errors(good, 'static')).toContain('only modal cases carry a spinSweep');
    expect(errors({ ...good, axis: [0, 0, 0] })).toContain('spinSweep.axis');
    expect(errors({ ...good, axis: [1, 'x', 0] })).toContain('spinSweep.axis');
    expect(errors({ ...good, point: [0, 0] })).toContain('spinSweep.point');
    expect(errors({ ...good, rotorId: '' })).toContain('spinSweep.rotorId');
    expect(spinSweepErrors({ type: 'modal', spinSweep: good, frequencyRangeHz: { min: 70 } }, where).join()).toContain(
      'frequencyRangeHz minimum',
    );
    expect(spinSweepErrors({ type: 'modal', spinSweep: good, frequencyRangeHz: { max: 900 } }, where)).toEqual([]);
    expect(errors({ ...good, rotorId: 3 })).toContain('spinSweep.rotorId');
    expect(errors({ ...good, rpm: [] })).toContain('spinSweep.rpm must hold');
    expect(errors({ ...good, rpm: 'fast' })).toContain('spinSweep.rpm must hold');
    expect(errors({ ...good, rpm: Array.from({ length: 25 }, (_, index) => index + 1) })).toContain('spinSweep.rpm must hold');
    expect(errors({ ...good, rpm: [200, 100] })).toContain('strictly increasing');
    expect(errors({ ...good, rpm: [0, 100] })).toContain('strictly increasing');
    expect(errors({ ...good, rpm: [100, 'x'] })).toContain('strictly increasing');
    expect(errors({ ...good, rpm: [100, Number.NaN] })).toContain('strictly increasing');
  });

  it('a whole document with a malformed sweep is refused by the analysis validator', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: [100, 200] });
    const raw = JSON.parse(JSON.stringify(modal.recorded)) as {
      analysis: { cases: Record<string, { spinSweep: Record<string, unknown> }> };
    };
    expect(analysisErrors(raw as unknown as Record<string, unknown>)).toEqual([]);
    const target = raw.analysis.cases[modal.bar.analysisId];
    if (target === undefined) throw new Error('no case');
    target.spinSweep['rpm'] = [200, 100];
    expect(analysisErrors(raw as unknown as Record<string, unknown>).join()).toContain('strictly increasing');
  });
});

describe('spin sweep deck', () => {
  const sweptText = (rpm: readonly number[]): string => {
    const modal = eigenCase({ type: 'modal', spinRpm: rpm });
    const written = writeInp(modal.recorded, modal.bar.analysisId, modal.mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    return written.text;
  };

  it('writes the unspun modal step, then a CENTRIF static step and a PERTURBATION frequency step per speed', () => {
    const text = sweptText([600, 1200]);
    const steps = text.slice(text.indexOf('** modal analysis, unspun'));
    expect(steps.match(/^\*STEP/gm)).toHaveLength(5);
    expect(steps.match(/^\*STEP, PERTURBATION$/gm)).toHaveLength(2);
    expect(steps.match(/^\*STEP, NLGEOM$/gm)).toHaveLength(2);
    expect(steps.match(/^\*FREQUENCY$/gm)).toHaveLength(3);
    const omega = (2 * Math.PI * 600) / 60;
    expect(steps).toContain(`EALL, CENTRIF, ${Number((omega * omega).toPrecision(12))}, 0, 0, 0, 0, 0, 1`);
    expect(steps.indexOf('*NODE FILE')).toBeLessThan(steps.indexOf('CENTRIF'));
    expect(steps.match(/^\*NODE FILE$/gm)).toHaveLength(1);
    expect(steps.match(/^\*NODE FILE, NSET=NSPINMAC$/gm)).toHaveLength(2);
    expect(text).toMatch(/^\*NSET, NSET=NSPINMAC\n\d+, \d+/m);
    expect(steps.match(/^\*NODE FILE, FREQUENCY=0$/gm)).toHaveLength(2);
    expect(steps.match(/^\*BOUNDARY$/gm)).toHaveLength(3);
  });

  it('normalizes the axis and converts the point to the analysis length unit; a beam part gets no NLGEOM (ccx 2.21 stops on expanded beams)', () => {
    const base = beamBar({}, 'modal');
    let next = supportsAndLoad(base.doc, base.analysisId, base.barId);
    next = mustRun(next, 'set_modal_spin_sweep', { analysisId: base.analysisId, axis: [0, 0, 5], point: [1, 2, 3], rpm: [900] });
    const { mesh } = beamMeshOf(next, base.analysisId);
    const written = writeInp(next, base.analysisId, mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    expect(written.text).toContain(', 1, 2, 3, 0, 0, 1');
    expect(written.text).not.toContain('NLGEOM');
    // ccx writes the expanded nodes of a beam: no node set can name them, so every node writes its spun shape
    expect(written.text).toContain('spun mode shapes of every node');
    expect(written.text).not.toContain('NSPINMAC');
    expect(written.text.match(/^\*STEP, PERTURBATION$/gm)).toHaveLength(1);
  });

  it('refuses a sweep without supports (the preload step would be singular)', () => {
    const modal = eigenCase({ type: 'modal', support: 'none', spinRpm: [600] });
    const written = writeInp(modal.recorded, modal.bar.analysisId, modal.mesh);
    expect('code' in written && written.code).toBe('FEA_NO_CONSTRAINTS');
  });

  it('the BDF export refuses a sweep', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: [600] });
    const written = writeBdf(modal.recorded, modal.bar.analysisId, modal.mesh);
    expect('code' in written && written.code).toBe('FEA_BDF_UNSUPPORTED');
  });

  it('a plain modal case keeps its single-step deck', () => {
    const modal = eigenCase({ type: 'modal' });
    const written = writeInp(modal.recorded, modal.bar.analysisId, modal.mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    expect(written.text).not.toContain('PERTURBATION');
    expect(written.text.match(/^\*STEP/gm)).toHaveLength(1);
  });
});

describe('eigenvalue tables per step', () => {
  it('reads the tables in step order: unspun first (the plain report), then each speed', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: RPM, dat: spinModalDat(STEPS) });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no case');
    const report = eigenReport(analysis, modal.results);
    if (report?.kind !== 'modal') throw new Error('not modal');
    expect(report.modes.map((mode) => mode.frequencyHz)).toEqual(STEPS[0]);
    expect(report.spin).toEqual(STEPS.map((frequenciesHz, index) => ({ rpm: [0, ...RPM][index], frequenciesHz })));
  });

  it('a .dat with another number of tables keeps the unspun report and warns', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: RPM, dat: spinModalDat(STEPS.slice(0, 2)) });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no case');
    const report = eigenReport(analysis, modal.results);
    if (report?.kind !== 'modal') throw new Error('not modal');
    expect(report.spin).toBeUndefined();
    expect(report.warnings.join()).toContain('the sweep needs 4');
  });

  it('a case without a sweep has no spin entry', () => {
    const modal = eigenCase({ type: 'modal', dat: modalDat([100, 400]) });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no case');
    const report = eigenReport(analysis, modal.results);
    expect(report?.kind === 'modal' && report.spin).toBeFalsy();
  });

  it('the multi-table text parses to one eigenvalue table per step', () => {
    expect(parseDat(spinModalDat(STEPS)).tables.filter((table) => table.title.startsWith('eigenvalues'))).toHaveLength(4);
  });
});

function swept(
  dat = spinModalDat(STEPS),
  sweepRotor = false,
): { doc: CadDocument; ctx: ReturnType<typeof eigenCase>['ctx']; analysisId: string } {
  const modal = eigenCase({ type: 'modal', spinRpm: RPM, dat });
  let doc = mustRun(modal.recorded, 'add_rigid_body', {
    entityIds: [modal.bar.boxId],
    id: 'frame',
    massKg: 1,
    inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
  });
  for (const [id, x] of [
    ['r1', 0],
    ['r2', 100],
  ] as const)
    doc = mustRun(doc, 'add_rotor', {
      id,
      body: 'frame',
      hub: [x, 0, 0],
      axis: [0, 0, 1],
      spin: 'ccw',
      diameter: 0.254,
      thrustCoefficient: 0.1,
      powerCoefficient: 0.05,
      source: 'test',
      rpm: 3000,
    });
  const stored = doc.analysis?.cases[modal.bar.analysisId];
  if (sweepRotor && stored?.spinSweep !== undefined && doc.analysis !== undefined)
    // the rotor id is provenance, not part of the input hash: the recorded results stay valid
    doc = {
      ...doc,
      analysis: {
        ...doc.analysis,
        cases: { ...doc.analysis.cases, [stored.id]: { ...stored, spinSweep: { ...stored.spinSweep, rotorId: 'r1' } } },
      },
    };
  return { doc, ctx: modal.ctx, analysisId: modal.bar.analysisId };
}

describe('check_rotor_resonance on a solved sweep', () => {
  interface Row {
    rotorId: string;
    harmonic: number;
    mode: number;
    frequencyHz: number;
    crossingRpm: number | null;
    crossingsRpm?: number[];
    minMarginPct: number | null;
    atOperating: { rpm: number; marginPct: number | null }[];
    status: string;
    reason: string | null;
  }
  interface Data {
    rows: Row[];
    sweep: { rotorId: string | null; rpm: number[]; drivenRotors: string[] } | null;
    note: string;
    svg: string | null;
    crossings: Row[];
  }

  const row = (data: Data, rotorId: string, harmonic: number, mode: number): Row => {
    const found = data.rows.find((entry) => entry.rotorId === rotorId && entry.harmonic === harmonic && entry.mode === mode);
    if (found === undefined) throw new Error(`no row ${rotorId} ${harmonic}P mode ${mode}`);
    return found;
  };

  it('4P crosses mode 1 at the root of f(rpm) - 4 rpm / 60: 1800 rpm, not the unspun 1500; margins at the operating speed come from the line', () => {
    const { doc, ctx, analysisId } = swept();
    const result = execute(
      doc,
      'check_rotor_resonance',
      { analysisId, rotors: ['r1'], rpmBand: [1000, 3000], harmonics: [4], operatingRpm: [1800, 3000] },
      ctx,
    );
    const data = result.data as Data;
    const mode1 = row(data, 'r1', 4, 1);
    expect(mode1.crossingRpm).toBe(1800);
    expect(mode1.crossingsRpm).toEqual([1800]);
    expect(mode1.minMarginPct).toBe(0);
    expect(mode1.frequencyHz).toBe(100);
    expect(mode1.atOperating[0]?.marginPct).toBe(0);
    expect(mode1.atOperating[1]?.marginPct).toBeCloseTo((Math.abs(145 - 200) / 200) * 100, 9);
    expect(data.sweep).toMatchObject({ rotorId: null, rpm: [0, ...RPM], drivenRotors: ['r1'] });
    expect(data.note).toContain('piecewise linear');
    expect(data.svg).toContain('<polyline');
    expect(data.svg).toContain('<circle');
    const mode2 = row(data, 'r1', 4, 2);
    expect(mode2.crossingRpm).toBeNull();
    expect(mode2.minMarginPct).toBeGreaterThan(100);
  });

  it('a band above the last swept speed is unknown (never extrapolated) and an operating speed above it has no margin', () => {
    const { doc, ctx, analysisId } = swept();
    const result = execute(
      doc,
      'check_rotor_resonance',
      {
        analysisId,
        rotors: ['r1'],
        rpmBand: [3000, 5000],
        harmonics: [4],
        operatingRpm: [5000],
        marginThresholdPct: 10,
        marginSource: 'test requirement',
      },
      ctx,
    );
    const mode1 = row(result.data as Data, 'r1', 4, 1);
    expect(mode1.status).toBe('unknown');
    expect(mode1.reason).toContain('above the swept range');
    expect(mode1.atOperating[0]?.marginPct).toBeNull();
  });

  it('a sweep named for rotor r1 drives r1 only; r2 keeps the horizontal unspun lines', () => {
    const { doc, ctx, analysisId } = swept(undefined, true);
    const result = execute(doc, 'check_rotor_resonance', { analysisId, rpmBand: [1000, 3000], harmonics: [4], plot: false }, ctx);
    const data = result.data as Data;
    expect(data.sweep?.drivenRotors).toEqual(['r1']);
    expect(row(data, 'r1', 4, 1).crossingRpm).toBe(1800);
    expect(row(data, 'r2', 4, 1).crossingRpm).toBe(1500);
    expect(row(data, 'r2', 4, 1).crossingsRpm).toBeUndefined();
    expect(data.svg).toBeNull();
  });

  it('is pure and reports a sweep whose tables are incomplete as FLL_SPIN_RESULTS_MISSING', () => {
    const complete = swept();
    expectPure(complete.doc, () =>
      execute(complete.doc, 'check_rotor_resonance', { analysisId: complete.analysisId, rpmBand: [1000, 3000] }, complete.ctx),
    );
    const broken = swept(spinModalDat(STEPS.slice(0, 2)));
    const result = execute(broken.doc, 'check_rotor_resonance', { analysisId: broken.analysisId, rpmBand: [1000, 3000] }, broken.ctx);
    expect(result.error?.code).toBe('FLL_SPIN_RESULTS_MISSING');
    expect(result.affected).toEqual([]);
  });

  it('a frequency that is not a number in a later step is refused the same way', () => {
    const broken = swept(spinModalDat([[100, 400], [110, 405], [130], [160, 430]]));
    const result = execute(broken.doc, 'check_rotor_resonance', { analysisId: broken.analysisId, rpmBand: [1000, 3000] }, broken.ctx);
    expect(result.error?.code).toBe('FLL_SPIN_RESULTS_MISSING');
  });
});

describe('Campbell SVG with swept lines', () => {
  it('draws a polyline per swept mode, clamped into the plot, with the horizontal lines of unswept modes kept', () => {
    const svg = campbellSvg(
      {
        modes: [
          {
            mode: 1,
            frequencyHz: 100,
            curve: [
              { rpm: 0, hz: 100 },
              { rpm: 1200, hz: 110 },
              { rpm: 99999, hz: 5000 },
            ],
          },
          { mode: 2, frequencyHz: 50 },
        ],
        harmonics: [{ harmonic: 4, label: '4P' }],
        bands: [{ rotorId: 'r1', lowRpm: 1000, highRpm: 3000 }],
        crossings: [{ rpm: 1800, frequencyHz: 120 }],
      },
      'swept',
    );
    expect(svg.match(/<polyline/g)).toHaveLength(1);
    expect(svg).toContain('mode 2 50 Hz');
    expect(svg).toContain('(unspun)');
  });
});

describe('spin sweep guards and cautions', () => {
  const withBand = (source: CadDocument, analysisId: string, patch: Record<string, unknown>): CadDocument => {
    const stored = source.analysis?.cases[analysisId];
    if (stored === undefined || source.analysis === undefined) throw new Error('no case');
    return { ...source, analysis: { ...source.analysis, cases: { ...source.analysis.cases, [analysisId]: { ...stored, ...patch } } } };
  };
  const sweepParams = (analysisId: string): Record<string, unknown> => ({ analysisId, axis: [0, 0, 1], point: [0, 0, 0], rpm: [100] });

  it('refuses a frequency band minimum with a sweep (FLL_SPIN_BAND), in the command and in the deck; a band maximum is fine', () => {
    const modal = eigenCase({ type: 'modal' });
    const id = modal.bar.analysisId;
    const banded = withBand(modal.recorded, id, { frequencyRangeHz: { min: 70 } });
    const result = execute(banded, 'set_modal_spin_sweep', sweepParams(id));
    expect(result.error?.code).toBe('FLL_SPIN_BAND');
    expect(result.error?.remediation).toContain('minimum of frequencyRangeHz');
    expectNoOp(result, banded);
    const swept = eigenCase({ type: 'modal', spinRpm: [100] });
    const written = writeInp(withBand(swept.recorded, id, { frequencyRangeHz: { min: 70 } }), id, swept.mesh);
    expect('code' in written && written.code).toBe('FLL_SPIN_BAND');
    expect(
      execute(withBand(modal.recorded, id, { frequencyRangeHz: { max: 900 } }), 'set_modal_spin_sweep', sweepParams(id)).error,
    ).toBeUndefined();
  });

  it('the curves of results solved under a band minimum are refused: a mode stiffening across it would shift every later position', () => {
    const modal = eigenCase({ type: 'modal', spinRpm: RPM, dat: spinModalDat(STEPS) });
    const analysis = modal.recorded.analysis?.cases[modal.bar.analysisId];
    if (analysis === undefined || modal.results === null) throw new Error('no case');
    const report = eigenReport(analysis, modal.results);
    if (report?.kind !== 'modal') throw new Error('not modal');
    expect(modeCurves(analysis, report, report.modes, null)).toBeInstanceOf(Map);
    expect(modeCurves({ ...analysis, frequencyRangeHz: { min: 70 } }, report, report.modes, null)).toContain(
      'shifts every later mode position',
    );
  });

  it('names the loads a sweep does not apply (summary and deck comment) and refuses non-zero prescribed displacements (FLL_SPIN_DISPLACEMENT)', () => {
    const loaded = eigenCase({ type: 'modal', load: true });
    const id = loaded.bar.analysisId;
    const set = execute(loaded.recorded, 'set_modal_spin_sweep', sweepParams(id));
    expect(set.summary).toContain('NOT applied in the sweep (centrifugal preload only): P');
    const withSweep = eigenCase({ type: 'modal', load: true, spinRpm: [100] });
    const written = writeInp(withSweep.recorded, withSweep.bar.analysisId, withSweep.mesh);
    if (!('text' in written)) throw new Error(JSON.stringify(written));
    expect(written.text).toContain('** loads of the case are not written');
    const displacement = (dofs: Record<string, number>): CadDocument =>
      mustRun(loaded.recorded, 'add_fea_constraint', {
        analysisId: id,
        name: 'push',
        kind: 'displacement',
        dofs,
        target: { entityId: loaded.bar.boxId, facesNear: [[2, 0.5, 0.5]] },
      });
    const displaced = displacement({ ux: 0.5 });
    const refused = execute(displaced, 'set_modal_spin_sweep', sweepParams(id));
    expect(refused.error?.code).toBe('FLL_SPIN_DISPLACEMENT');
    expectNoOp(refused, displaced);
    expect(execute(displacement({ ux: 0 }), 'set_modal_spin_sweep', sweepParams(id)).error).toBeUndefined();
    const later = eigenCase({ type: 'modal', spinRpm: [100], support: 'none' });
    expect(later.recorded.analysis?.cases[later.bar.analysisId]?.spinSweep).toBeDefined();
  });
});

const rotorParams = (id: string, hub: number[], axis: number[]): Record<string, unknown> => ({
  id,
  body: 'frame',
  hub,
  axis,
  spin: 'ccw',
  diameter: 0.254,
  thrustCoefficient: 0.1,
  powerCoefficient: 0.05,
  source: 'test',
  rpm: 3000,
});

describe('tracking cautions of three lines', () => {
  const eigen = {
    kind: 'modal',
    modes: [1, 2, 3].map((mode) => ({ mode, frequencyHz: 30 })),
    spin: [
      { rpm: 0, frequenciesHz: [30, 40, 50] },
      { rpm: 1500, frequenciesHz: [20, 24, 32] },
      { rpm: 3000, frequenciesHz: [44, 60, 70] },
    ],
  } as unknown as Parameters<typeof trackingCautions>[0];

  it('a third line that changes position hides nothing: tracked A 20 -> 60, B 32 -> 44, C 24 -> 70 cross the 1P ray (25 -> 50 Hz) at 2000 and 2308 rpm, and all three sorted lines are flagged', () => {
    const cautions = trackingCautions(eigen, null, 1, { low: 2000, high: 3000 });
    expect([...cautions.keys()]).toEqual([1, 2, 3]);
    expect(cautions.get(2)).toContain('sorted modes 1..3');
    // the sorted line 2 (24 -> 60) crosses the ray at 1636 rpm, outside the band: its visible margins pass a 5 % requirement without the flag
    const curve = { rpm: [0, 1500, 3000], hz: [40, 24, 60] };
    expect(sweepCrossings(curve, 1, 2000, 3000)).toEqual([]);
  });

  const withSpin = (spin: { rpm: number; frequenciesHz: number[] }[]): typeof eigen =>
    ({ kind: 'modal', modes: [1, 2, 3].map((mode) => ({ mode, frequencyHz: 30 })), spin }) as unknown as typeof eigen;

  it('the two-line example is flagged (R_up 40 against 2 x 28)', () => {
    const two = withSpin([
      { rpm: 0, frequenciesHz: [20, 32] },
      { rpm: 1500, frequenciesHz: [20, 32] },
      { rpm: 3000, frequenciesHz: [44, 60] },
    ]);
    expect([...trackingCautions(two, null, 1, { low: 1500, high: 3000 }).keys()]).toEqual([1, 2]);
  });

  it('flat, separated lines under a growing blade-passing ray stay clear (4P 100 -> 200 Hz, lines 90 -> 95 and 260 -> 265 Hz: R_up 175 against 2 x 5)', () => {
    const flat = withSpin([
      { rpm: 0, frequenciesHz: [90, 260] },
      { rpm: 1500, frequenciesHz: [90, 260] },
      { rpm: 3000, frequenciesHz: [95, 265] },
    ]);
    expect(trackingCautions(flat, null, 4, { low: 1500, high: 3000 }).size).toBe(0);
  });

  it('the measured blade stays clear: [72.66, 134.48, 425.83] -> [86.63, 135.82, 439.9] Hz under rays through every gap', () => {
    const blade = withSpin([
      { rpm: 0, frequenciesHz: [67.5, 134.05, 420.57] },
      { rpm: 1500, frequenciesHz: [72.66, 134.48, 425.83] },
      { rpm: 3000, frequenciesHz: [86.63, 135.82, 439.9] },
    ]);
    // 1P is 25 -> 50 Hz (below all lines), 2P 50 -> 100 (below / inside mode 1 only at the end), 4P 100 -> 200 (between modes 1 and 2), 8P 200 -> 400 (between modes 2 and 3)
    for (const harmonic of [1, 2, 4, 8, 12]) expect(trackingCautions(blade, null, harmonic, { low: 1500, high: 3000 }).size).toBe(0);
  });

  it('a ray outside the lines at an end, a band that misses the segment, and no band flag nothing', () => {
    expect(trackingCautions(eigen, null, 1, { low: 0, high: 1000 }).size).toBe(0);
    expect(trackingCautions(eigen, null, 1, null).size).toBe(0);
  });

  it('end to end: the three-line fixture is unknown for every row, not pass, at a 5 % requirement', () => {
    const modal = eigenCase({
      type: 'modal',
      spinRpm: [1500, 3000],
      dat: spinModalDat([
        [30, 40, 50],
        [20, 24, 32],
        [44, 60, 70],
      ]),
    });
    let doc = mustRun(modal.recorded, 'add_rigid_body', {
      entityIds: [modal.bar.boxId],
      id: 'frame',
      massKg: 1,
      inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
    });
    doc = mustRun(doc, 'add_rotor', rotorParams('r1', [0, 0, 0], [0, 0, 1]));
    const result = execute(
      doc,
      'check_rotor_resonance',
      {
        analysisId: modal.bar.analysisId,
        rpmBand: [2000, 3000],
        harmonics: [1],
        marginThresholdPct: 5,
        marginSource: 'test requirement',
        plot: false,
      },
      modal.ctx,
    );
    const rows = (result.data as { rows: { status: string }[] }).rows;
    expect(rows.map((row) => row.status)).toEqual(['unknown', 'unknown', 'unknown']);
  });
});

describe('check_rotor_resonance: tracking cautions, covered failures, driven rotors, moved rotor', () => {
  interface Report {
    rows: { mode: number; status: string; reason: string | null; minMarginPct: number | null }[];
    status: string;
    reviewRequired: boolean;
    warnings: { code: string; remediation: string }[];
    sweep: { drivenRotors: string[]; notDriven: { rotorId: string; reason: string }[]; tolerances: unknown; extraction: unknown } | null;
  }
  type Setup = { doc: CadDocument; ctx: ReturnType<typeof eigenCase>['ctx']; analysisId: string };
  const reportOf = (setup: Setup, params: Record<string, unknown>, doc: CadDocument = setup.doc): Report =>
    execute(doc, 'check_rotor_resonance', { analysisId: setup.analysisId, plot: false, ...params }, setup.ctx).data as Report;
  const REQUIREMENT = { marginSource: 'test requirement' };

  function counterExample(): Setup {
    // sorted tables of tracked A 20 -> 60 Hz and B 32 -> 44 Hz over 1500 -> 3000 rpm; the 1P ray is 25 -> 50 Hz
    const modal = eigenCase({
      type: 'modal',
      spinRpm: [1500, 3000],
      dat: spinModalDat([
        [20, 32],
        [20, 32],
        [44, 60],
      ]),
    });
    let doc = mustRun(modal.recorded, 'add_rigid_body', {
      entityIds: [modal.bar.boxId],
      id: 'frame',
      massKg: 1,
      inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
    });
    doc = mustRun(doc, 'add_rotor', rotorParams('r1', [0, 0, 0], [0, 0, 1]));
    return { doc, ctx: modal.ctx, analysisId: modal.bar.analysisId };
  }

  it('a ray between two adjacent sorted modes at both ends of a segment is unknown, not a silent pass (12 % / 20 % margins would pass 10 %)', () => {
    const data = reportOf(counterExample(), { rpmBand: [1500, 3000], harmonics: [1], marginThresholdPct: 10, ...REQUIREMENT });
    expect(data.rows.map((row) => row.status)).toEqual(['unknown', 'unknown']);
    expect(data.rows[0]?.reason).toContain('could cross it unseen');
    expect(data.rows[0]?.minMarginPct).toBeCloseTo(12, 9);
    expect(data.rows[1]?.minMarginPct).toBeCloseTo(20, 9);
    expect(data.status).toBe('unknown');
    expect(data.reviewRequired).toBe(true);
  });

  it('a margin below the requirement still fails when a caution stands; modes far from the ray pass', () => {
    const failed = reportOf(counterExample(), { rpmBand: [1500, 3000], harmonics: [1], marginThresholdPct: 15, ...REQUIREMENT });
    expect(failed.rows[0]?.status).toBe('fail');
    expect(failed.rows[0]?.reason).toContain('margin below 15 %; ');
    expect(failed.status).toBe('fail');
    const far = swept();
    const passed = reportOf(far, { rotors: ['r1'], rpmBand: [1200, 2400], harmonics: [4], marginThresholdPct: 10, ...REQUIREMENT });
    expect(passed.rows.find((row) => row.mode === 2)?.status).toBe('pass');
  });

  it('a crossing in the covered part of a band that runs above the swept range is a fail (margin 0), keeping the coverage reason', () => {
    const data = reportOf(swept(), { rotors: ['r1'], rpmBand: [1000, 5000], harmonics: [4], marginThresholdPct: 10, ...REQUIREMENT });
    const mode1 = data.rows.find((row) => row.mode === 1);
    expect(mode1?.status).toBe('fail');
    expect(mode1?.reason).toContain('above the swept range');
  });

  it('a sweep by axis drives the rotors on that axis only: a hub off the line or a tilted axis stays unswept and is listed with the reason', () => {
    const base = swept();
    let doc = mustRun(base.doc, 'add_rotor', rotorParams('r3', [0, 0, 40], [1, 0, 0]));
    doc = mustRun(doc, 'add_rotor', rotorParams('r4', [0, 0, 80], [0, 0, 1]));
    const data = reportOf(base, { rpmBand: [1000, 3000], harmonics: [4] }, doc);
    expect(data.sweep?.drivenRotors).toEqual(['r1', 'r4']);
    expect(data.sweep?.notDriven.map((entry) => entry.rotorId)).toEqual(['r2', 'r3']);
    expect(data.sweep?.notDriven.find((entry) => entry.rotorId === 'r2')?.reason).toContain('hub is not on the sweep axis line');
    expect(data.sweep?.notDriven.find((entry) => entry.rotorId === 'r3')?.reason).toContain('not parallel');
    expect(data.sweep?.tolerances).toEqual({
      parallelDeg: 1,
      onAxis: { value: 0.001, unit: 'rotor diameter (hub distance from the axis line)' },
      swapReach: 2,
      macMin: 0.8,
      defaulted: true,
      source: 'llull heuristic',
    });
    expect(data.sweep?.extraction).toMatchObject({
      extraModes: 2,
      gyroscopic: false,
      defaulted: true,
      source: 'llull heuristic',
      rule: expect.stringContaining('gyroscopic sweep asks `modes`'),
    });
  });

  it('a rotor the sweep does not drive is unknown with that reason and the report needs review (its unswept 4P crossing at 1500 rpm lies outside the band, which used to read pass)', () => {
    const base = swept();
    const band = { rotors: ['r1', 'r2'], rpmBand: [1600, 2500], harmonics: [4], marginThresholdPct: 5, ...REQUIREMENT };
    const data = reportOf(base, band);
    const rows = (rotorId: string): { status: string; reason: string | null }[] =>
      (data as unknown as { rows: { rotorId: string; status: string; reason: string | null }[] }).rows.filter(
        (row) => row.rotorId === rotorId,
      );
    expect(rows('r2').every((row) => row.status === 'unknown' && row.reason?.includes('is not driven by the spin sweep'))).toBe(true);
    expect(rows('r1').find((row) => row.status === 'fail')).toBeDefined();
    expect(data.reviewRequired).toBe(true);
    const onlyR2 = reportOf(base, { ...band, rotors: ['r2'] });
    expect(onlyR2.status).toBe('unknown');
    expect(onlyR2.reviewRequired).toBe(true);
  });

  it('the on-axis tolerance follows the document unit: in a metre document a rotor 0.2 mm off the line is driven, 1 mm off is not (0.254 mm allowance)', () => {
    const { doc, ctx } = swept();
    const metres = { ...doc, units: 'm' } as CadDocument;
    const driven = (offsetMetres: number): string[] => [
      ...drivenRotors(metres, { axis: [0, 0, 1], point: [offsetMetres, 0, 0], rpm: [100] }, ['r1'], ctx).driven,
    ];
    expect(driven(0.0002)).toEqual(['r1']);
    expect(driven(0.001)).toEqual([]);
    const inches = { ...doc, units: 'in' } as CadDocument;
    const drivenIn = (offsetInches: number): string[] => [
      ...drivenRotors(inches, { axis: [0, 0, 1], point: [offsetInches, 0, 0], rpm: [100] }, ['r1'], ctx).driven,
    ];
    expect(drivenIn(0.009)).toEqual(['r1']);
    expect(drivenIn(0.011)).toEqual([]);
  });

  it('the on-axis tolerance is an absolute distance (0.001 rotor diameters): a rounded point drives the rotor, a point far along the axis does not hide a hub that is off the line', () => {
    const { doc, ctx } = swept();
    const rotors = ['r1', 'r2'];
    const sweepAt = (point: [number, number, number]): ReturnType<typeof drivenRotors> =>
      drivenRotors(doc, { axis: [0, 0, 1], point, rpm: [100] }, rotors, ctx);
    // r1 hub (0, 0, 0), r2 hub (100, 0, 0), rotor diameter 0.254 m = 254 mm: tolerance 0.254 mm
    expect([...sweepAt([0.0044, 0, 45.2]).driven]).toEqual(['r1']);
    expect([...sweepAt([0, 0, 1e6]).driven]).toEqual(['r1']);
    expect(sweepAt([0, 0, 1e6]).notDriven.map((entry) => entry.rotorId)).toEqual(['r2']);
    expect([...sweepAt([100.2, 0, 7]).driven]).toEqual(['r2']);
    expect(sweepAt([0.3, 0, 0]).notDriven.map((entry) => entry.rotorId)).toContain('r1');
  });

  it('warns and requires review when the rotor of the sweep was edited after it (FLL_SPIN_ROTOR_MOVED), or is gone', () => {
    const base = swept(undefined, true);
    const params = { rotors: ['r1'], rpmBand: [100, 500], harmonics: [1], bladeCount: 2, marginThresholdPct: 5, ...REQUIREMENT };
    const quiet = reportOf(base, params);
    expect(quiet.warnings).toEqual([]);
    expect(quiet.status).toBe('pass');
    expect(quiet.reviewRequired).toBe(false);
    const flight = base.doc.flight;
    const r1 = flight?.rotors['r1'];
    if (flight === undefined || r1 === undefined) throw new Error('no rotor');
    const moved = { ...base.doc, flight: { ...flight, rotors: { ...flight.rotors, r1: { ...r1, hub: [5, 0, 0] } } } } as CadDocument;
    const data = reportOf(base, params, moved);
    expect(data.warnings.map((warning) => warning.code)).toEqual(['FLL_SPIN_ROTOR_MOVED']);
    expect(data.warnings[0]?.remediation).toContain('set_modal_spin_sweep again');
    // the frequencies belong to the old axis: the swept rows are unknown with the warning as the reason, never pass
    expect(data.rows.every((row) => row.status === 'unknown' && row.reason?.includes('FLL_SPIN_ROTOR_MOVED'))).toBe(true);
    expect(data.status).toBe('unknown');
    expect(data.reviewRequired).toBe(true);
    const gone = { ...base.doc, flight: { ...flight, rotors: { r2: flight.rotors['r2'] } } } as CadDocument;
    expect(reportOf(base, { rpmBand: [100, 500], harmonics: [1] }, gone).warnings.map((warning) => warning.code)).toEqual([
      'FLL_SPIN_ROTOR_MOVED',
    ]);
  });
});
