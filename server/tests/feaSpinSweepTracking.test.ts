/**
 * Mode tracking of a spin sweep (14 FLL-D27) on REAL CalculiX 2.21: a rotating steel cantilever blade of 500 x 20 mm (flap, bending parallel to the rotation axis) x 21 mm (lag, bending in
 * the rotation plane), B32 beam idealization, spun about z through the root. Unspun the flap mode is lower than the lag mode (EI ratio, f_lag / f_flap = 1.05), centrifugal stiffening raises
 * flap faster than lag (Southwell K = 1.1933 against K - 1), so the two lines CROSS between 1200 and 1800 rpm. The planes of a doubly symmetric beam are uncoupled, so the crossing is a true
 * crossing of mode shapes. The sorted frequencies swap their roles there (the lowest mode is flap before the crossing, lag after), the tracked lines must not.
 * References: the Ritz solution of the Euler-Bernoulli rotating beam (`rotatingBeamRitz.ts`), flap and lag, within 1 % (measured in feaSpinSweep.test.ts: 0.3 to 0.7 %).
 * Skipped without CalculiX.
 */

import { appendFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireTools } from '../../tests/requireTool';
import { isRecord } from '@lib/isRecord';
import { FEA_TOOL_ENV, HAS_CCX } from './feaTestSupport';
import { dataOf, Workspace } from './feaThermomechSupport';
import { rotatingBeamHz } from './rotatingBeamRitz';

const workspace = new Workspace();
afterAll(() => workspace.dispose());

const LENGTH = 500;
const THICKNESS = 20;
const WIDTH = 21;
const E = 210000;
const RHO = 7.8e-9;
const SPEEDS = [600, 1200, 1800, 2400, 3000, 3600];
const AREA = WIDTH * THICKNESS;
const FLAP_INERTIA = (WIDTH * THICKNESS ** 3) / 12;
const LAG_INERTIA = (THICKNESS * WIDTH ** 3) / 12;

const ritz = (rpm: number, plane: 'flap' | 'lag'): number =>
  rotatingBeamHz({ E, rho: RHO, area: AREA, inertia: plane === 'flap' ? FLAP_INERTIA : LAG_INERTIA, length: LENGTH, hub: 0, rpm, plane });

const plan = (modes = 4, speeds: number[] = SPEEDS): Record<string, unknown>[] => [
  { command: 'set_units', params: { units: 'mm' } },
  { command: 'add_box', params: { size: [LENGTH, WIDTH, THICKNESS], position: [0, -WIDTH / 2, -THICKNESS / 2], anchor: 'min' }, as: 'bar' },
  { command: 'create_material', params: { name: 'st', density: 0.0078 } },
  {
    command: 'add_material_model',
    params: {
      material: 'st',
      id: 'elastic',
      model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
      basis: 'company',
      source: { citation: 'test input' },
    },
  },
  { command: 'define_constitutive_set', params: { material: 'st', set: { id: 'set', elastic: 'elastic' }, makeDefault: true } },
  { command: 'assign_material', params: { materialName: 'st', entityIds: ['$bar'] } },
  { command: 'create_analysis', params: { name: 'blade', analysisType: 'modal', modes }, as: 'an' },
  { command: 'set_part_idealization', params: { analysisId: '$an', entityId: '$bar', idealization: 'beam' } },
  {
    command: 'add_fea_constraint',
    params: { analysisId: '$an', name: 'root', kind: 'fixed', target: { entityId: '$bar', facesNear: [[0, 0, 0]] } },
  },
  { command: 'set_mesh_controls', params: { analysisId: '$an', globalSize: LENGTH / 16, order: 2 } },
  { command: 'set_modal_spin_sweep', params: { analysisId: '$an', axis: [0, 0, 1], point: [0, 0, 0], rpm: speeds } },
  { command: 'add_rigid_body', params: { entityIds: ['$bar'], id: 'frame', massKg: 1, inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0] } },
  {
    command: 'add_rotor',
    params: {
      id: 'r1',
      body: 'frame',
      hub: [0, 0, 0],
      axis: [0, 0, 1],
      spin: 'ccw',
      diameter: 1,
      thrustCoefficient: 0.1,
      powerCoefficient: 0.05,
      source: 'test',
      rpm: 3000,
    },
  },
];

interface Row {
  harmonic: number;
  mode: number;
  crossingsRpm?: number[];
  status: string;
  reason: string | null;
}

/** Crossing of piecewise-linear line `hz` (at 0 and SPEEDS rpm) with the ray `harmonic` rpm / 60. */
function linearCrossing(hz: number[], harmonic: number): number | null {
  const rpm = [0, ...SPEEDS];
  for (let index = 0; index + 1 < rpm.length; index += 1) {
    const [a, b] = [rpm[index] ?? 0, rpm[index + 1] ?? 0];
    const [ga, gb] = [(hz[index] ?? 0) - (harmonic * a) / 60, (hz[index + 1] ?? 0) - (harmonic * b) / 60];
    if (ga * gb < 0) return a + ((b - a) * ga) / (ga - gb);
  }
  return null;
}

const READY = requireTools([['calculix', HAS_CCX]]);

describe.skipIf(READY)('spin sweep mode tracking solved by CalculiX', () => {
  it('flap and lag lines cross at the Ritz speed and the tracked lines follow the mode shapes through the crossing, which sorting cannot', async () => {
    const file = path.join(workspace.dir, 'tracking.plan.json');
    writeFileSync(file, JSON.stringify(plan()));
    const session = workspace.open('tracking');
    const analysisId = await session.idOf(file, 'an');
    await session.mesh(analysisId);
    await session.solve(analysisId);

    const report = await session.cli('analysis_report', `analysisId=${analysisId}`);
    const eigen = dataOf(report.json)['eigen'];
    if (!isRecord(eigen) || !Array.isArray(eigen['spin']) || !Array.isArray(eigen['spinMac']))
      throw new Error(String(report.json['summary']));
    const spin = eigen['spin'] as { rpm: number; frequenciesHz: number[] }[];
    const macs = eigen['spinMac'] as number[][][];
    expect(macs).toHaveLength(SPEEDS.length);
    // extraction margin (FLL-D38): 4 unspun modes, the spun steps hold 4 + 2 on real ccx; the first matrix is 4 x 6, the later ones 6 x 6
    expect(spin.map((point) => point.frequenciesHz.length)).toEqual([4, ...SPEEDS.map(() => 6)]);
    expect(macs.map((matrix) => [matrix.length, matrix[0]?.length])).toEqual([[4, 6], ...SPEEDS.slice(1).map(() => [6, 6])]);
    // the sorted frequencies swap flap / lag across the crossing: sorted line 1 is the flap line below it and the lag line above it
    const flap = [0, ...SPEEDS].map((rpm) => ritz(rpm, 'flap'));
    const lag = [0, ...SPEEDS].map((rpm) => ritz(rpm, 'lag'));
    const swappedAt = flap.findIndex((value, index) => value > (lag[index] ?? 0));
    expect(swappedAt, 'flap overtakes lag inside the sweep (Ritz)').toBeGreaterThan(0);
    expect(swappedAt).toBeLessThan(SPEEDS.length);

    const checked = await session.cli(
      'check_rotor_resonance',
      `analysisId=${analysisId}`,
      'harmonics=[2]',
      `rpmBand=[${SPEEDS[0]},${SPEEDS[SPEEDS.length - 1]}]`,
      'plot=false',
    );
    expect(checked.code, String(checked.json['summary'])).toBe(0);
    const data = dataOf(checked.json);
    const sweep = isRecord(data['sweep']) ? data['sweep'] : {};
    const tracking = isRecord(sweep['tracking']) ? sweep['tracking'] : {};
    expect(tracking['method']).toBe('mac');
    expect(tracking['weighting']).toBe('none');
    expect(tracking['macMin']).toBe(0.8);
    expect(tracking['ambiguousSegments']).toEqual([]);
    const lines = (tracking['lines'] as { mode: number; frequenciesHz: number[] }[]).slice(0, 2);
    const [flapLine, lagLine] = [lines[0]?.frequenciesHz ?? [], lines[1]?.frequenciesHz ?? []];
    flap.forEach((exact, index) => expect(Math.abs((flapLine[index] ?? 0) / exact - 1), `flap line at step ${index}`).toBeLessThan(0.01));
    lag.forEach((exact, index) => expect(Math.abs((lagLine[index] ?? 0) / exact - 1), `lag line at step ${index}`).toBeLessThan(0.01));
    if (process.env['LLULL_SPIN_REPORT'] !== undefined)
      appendFileSync(
        process.env['LLULL_SPIN_REPORT'],
        `tracked flap ${JSON.stringify(flapLine)}\ntracked lag ${JSON.stringify(lagLine)}\nritz flap ${JSON.stringify(flap)}\nritz lag ${JSON.stringify(lag)}\nsorted lowest ${JSON.stringify(spin.map((point) => point.frequenciesHz[0]))}\nmin MAC per segment ${JSON.stringify(macs.map((matrix) => Math.min(...matrix.map((row, index) => row[index] ?? 0))))}\n`,
      );
    // the unsorted (tracked) lines cross each other: mode 1 is below mode 2 unspun and above it at the last speed
    expect(flapLine[0] ?? 0).toBeLessThan(lagLine[0] ?? 0);
    expect(flapLine[SPEEDS.length] ?? 0).toBeGreaterThan(lagLine[SPEEDS.length] ?? 0);
    // the sorted frequencies of the same solve never cross: lowest is the lag line after the crossing
    const sortedLowest = spin.map((point) => point.frequenciesHz[0] ?? 0);
    expect(sortedLowest[SPEEDS.length] ?? 0).toBeCloseTo(lagLine[SPEEDS.length] ?? 0, 6);

    // 2P crossings of the tracked mode lines, from the solved lines (flap crosses 2P later than lag: sorting would give mode 1 the lag crossing)
    const rows = (data['rows'] as Row[]).filter((row) => row.harmonic === 2);
    const flapRow = rows.find((row) => row.mode === 1);
    const lagRow = rows.find((row) => row.mode === 2);
    const expectedFlap = linearCrossing(flapLine, 2);
    const expectedLag = linearCrossing(lagLine, 2);
    expect(expectedFlap).not.toBeNull();
    expect(expectedLag).not.toBeNull();
    expect(flapRow?.crossingsRpm?.[0] ?? 0).toBeCloseTo(expectedFlap ?? 0, 6);
    expect(lagRow?.crossingsRpm?.[0] ?? 0).toBeCloseTo(expectedLag ?? 0, 6);
    expect(expectedFlap ?? 0).toBeGreaterThan(expectedLag ?? 0);
    // an unambiguous track needs no swap-reach caution: no row names tracking as its reason (a crossing is a fail or the missing threshold, not a tracking doubt)
    expect(rows.map((row) => row.reason ?? '').filter((reason) => /tracking|sorted/.test(reason))).toEqual([]);
  }, 400_000);

  it('a beam torsion mode is trackable on the raw expanded nodes (its corner nodes move): 8 modes, every mode has a partner of MAC above 0.99 (flap and lag swap in the first segment), nothing is shapeless', async () => {
    const file = path.join(workspace.dir, 'torsion.plan.json');
    writeFileSync(file, JSON.stringify(plan(8, [1500, 3000])));
    const session = workspace.open('torsion');
    const analysisId = await session.idOf(file, 'an');
    await session.mesh(analysisId);
    await session.solve(analysisId);
    const report = await session.cli('analysis_report', `analysisId=${analysisId}`);
    const eigen = dataOf(report.json)['eigen'];
    if (!isRecord(eigen) || !Array.isArray(eigen['spinMac'])) throw new Error(String(report.json['summary']));
    const modes = (eigen['modes'] as { frequencyHz: number }[]).map((mode) => mode.frequencyHz);
    if (process.env['LLULL_SPIN_REPORT'] !== undefined)
      appendFileSync(
        process.env['LLULL_SPIN_REPORT'],
        `torsion case: modes ${JSON.stringify(modes)} spin ${JSON.stringify(eigen['spin'])} mac ${JSON.stringify(eigen['spinMac'])}\n`,
      );
    // torsion of the 20 x 21 mm section: about (1 / 4 L) sqrt(G / rho), 1.5 to 1.7 kHz
    expect(modes.some((frequency) => frequency > 1400 && frequency < 1800)).toBe(true);
    expect(eigen['spinShapeless']).toEqual([[], [], []]);
    for (const matrix of eigen['spinMac'] as number[][][]) for (const line of matrix) expect(Math.max(...line)).toBeGreaterThan(0.99);
  }, 400_000);

  it('importing the solver .frd of a sweep keeps only the unspun modes as mode k and stores the MAC matrices (fea_import_results splits like fea_solve)', async () => {
    const env = FEA_TOOL_ENV as Record<string, string>;
    env['LLULL_FEA_KEEP'] = '1';
    const file = path.join(workspace.dir, 'import.plan.json');
    writeFileSync(file, JSON.stringify(plan(4, [1500, 3000])));
    const session = workspace.open('import');
    const analysisId = await session.idOf(file, 'an');
    await session.mesh(analysisId);
    const solved = await session.cli('fea_solve', `analysisId=${analysisId}`, 'timeoutS=300');
    delete env['LLULL_FEA_KEEP'];
    expect(solved.code, String(solved.json['summary'])).toBe(0);
    const jobDirectory = String(dataOf(solved.json)['jobDirectory']);
    const frd = path.join(jobDirectory, readdirSync(jobDirectory).find((name) => name.endsWith('.frd')) ?? 'job.frd');
    // the file holds 1 + 2 modal steps (4 modes each)
    expect(readFileSync(frd, 'utf8').match(/^\s+1PSTEP/gm)?.length).toBeGreaterThanOrEqual(5);
    const imported = await session.cli('fea_import_results', `analysisId=${analysisId}`, 'format=frd', `file=${frd}`);
    rmSync(jobDirectory, { recursive: true, force: true });
    expect(imported.code, String(imported.json['summary'])).toBe(0);
    const last = await session.cli('fea_result_field', `analysisId=${analysisId}`, 'field=u_mag', 'mode=4');
    const beyond = await session.cli('fea_result_field', `analysisId=${analysisId}`, 'field=u_mag', 'mode=5');
    expect(last.code, String(last.json['summary'])).toBe(0);
    expect(beyond.code).not.toBe(0);
    const stored: unknown = JSON.parse(
      gunzipSync(readFileSync(path.join(workspace.dir, 'cache', `${String(dataOf(imported.json)['resultsHash'])}.json.gz`))).toString(
        'utf8',
      ),
    );
    if (!isRecord(stored) || !Array.isArray(stored['steps']) || !Array.isArray(stored['spinMac'])) throw new Error('no stored results');
    expect(stored['steps']).toHaveLength(4);
    expect(stored['spinMac']).toHaveLength(2);
    expect(stored['spinMacNodes']).toBe(200);
  }, 400_000);
});
