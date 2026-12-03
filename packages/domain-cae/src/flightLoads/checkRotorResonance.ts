/** check_rotor_resonance: Campbell crossings of a solved modal analysis with the k.rpm/60 excitation of the flight model's rotors (14 FLL-M4). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { caseOf } from '../shared/access';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';
import { eigenReport } from '../results/eigenReport';
import { crossingRpm } from './campbellMath';
import { rowFigures } from './rowFigures';
import { refuseSpin } from './spinCodes';
import { drivenRotors, modeCurves, sweepReport, sweepTracking, trackingCautions } from './sweepData';
import { CAMPBELL_WIDTH, campbellSvg, crossingMarks } from './campbellSvg';
import { refuseFll } from './codes';
import { enteredCoverage, enteredFor, enteredNote, withEnteredLines, type EnteredLine } from './enteredModes';
import { rotorsOfFlightModel, trimmedRpm } from './rotorSource';
import {
  asLines,
  backwardNote,
  perturbationFrame,
  rotorCautionOf,
  perturbationModes,
  rotatingLines,
  whirlData,
  whirlUnavailableText,
  whirlWarnings,
  whirlFigures,
  whirlLines,
  campbellModes,
  type WhirlKind,
} from './whirlLines';

const NAME = 'check_rotor_resonance';
const HARMONIC_LIMIT = 100;

type Status = 'pass' | 'fail' | 'unknown';

interface Row {
  rotorId: string;
  harmonic: number;
  label: string;
  mode: number;
  /** Gyroscopic sweep rows: the whirl kind of the line (inertial frame); `mode` is then its rank among the lines of that kind and `frequencyHz` its value at the first swept speed. */
  whirl?: WhirlKind;
  /** Gyroscopic sweep rows: `rotating` (blade / rotating-frame forcing, f_rot = k rpm / 60) or `inertial` (fixed-frame forcing, whirl lines). */
  frame?: 'rotating' | 'inertial';
  /** Gyroscopic sweep, frame rotating: the lines the row is judged on, `coriolis` (rotatingHz of the CORIOLIS step) or the `perturbation` *FREQUENCY lines (no Coriolis term: fallback with a caution when the CORIOLIS result is unavailable). */
  source?: 'coriolis' | 'perturbation';
  /** Backward-whirl rows: the resonance rule (BACKWARD_RULE); entered-mode rows: what the line is and where it is judged from (FLL-D39). */
  note?: string;
  /** Spin sweep rows of a mode that entered the set (no unspun line follows it): `mode` is then a label past the unspun mode numbers, `frequencyHz` its value at its first speed. */
  entered?: true;
  frequencyHz: number;
  crossingRpm: number | null;
  minMarginPct: number | null;
  minMarginAtRpm: number | null;
  atOperating: readonly { rpm: number; excitationHz: number; marginPct: number | null }[];
  /** Spin sweep rows only (FLL-D25): every crossing of the swept mode line with the harmonic in the band. */
  crossingsRpm?: readonly number[] | undefined;
  status: Status;
  reason: string | null;
}

/**
 * Status of one row: unknown without a band or without a caller-given margin requirement; fail whenever the smallest margin (of the covered part of the band) is below it; else unknown while a
 * caution stands (band not covered by the sweep, sorted modes that may hide a crossing), else pass.
 */
function statusOf(
  minMargin: number | null,
  threshold: number | undefined,
  caution: string | null,
): { status: Status; reason: string | null } {
  if (minMargin === null)
    return { status: 'unknown', reason: caution ?? 'no rpm band for this rotor (give rpmBand or a controller / rotor speed)' };
  if (threshold === undefined) return { status: 'unknown', reason: 'no margin requirement given (marginThresholdPct + marginSource)' };
  if (minMargin < threshold) return { status: 'fail', reason: `margin below ${threshold} %${caution === null ? '' : `; ${caution}`}` };
  return caution === null ? { status: 'pass', reason: null } : { status: 'unknown', reason: caution };
}

/** The first inconsistent pair of inputs: a margin requirement without its source (or the reverse), an rpm band with low above high. */
function inputProblem(params: {
  marginThresholdPct?: number | undefined;
  marginSource?: string | undefined;
  rpmBand?: readonly [number, number] | undefined;
}): { code: string; message: string; paths: string[] } | null {
  if ((params.marginThresholdPct === undefined) !== (params.marginSource === undefined))
    return {
      code: 'FLL_THRESHOLD_SOURCE',
      message: 'marginThresholdPct and marginSource go together: a margin requirement needs the source it comes from',
      paths: ['marginThresholdPct', 'marginSource'],
    };
  if (params.rpmBand !== undefined && params.rpmBand[0] > params.rpmBand[1])
    return { code: 'FLL_BAND_INVALID', message: `rpmBand [${params.rpmBand.join(', ')}] has low above high`, paths: ['rpmBand'] };
  return null;
}

/** Trimmed rotor speeds when the caller gives a scenario and an airspeed / flight path without operatingRpm ({} when no trim is asked), else the refusal text of the trim. */
function operatingTrim(
  doc: CadDocument,
  params: {
    operatingRpm?: readonly number[] | undefined;
    scenario?: string | undefined;
    airspeedMps?: number | undefined;
    flightPathDeg?: number | undefined;
  },
  ctx: ExecutionContext,
): Record<string, number> | string {
  const asked = params.operatingRpm === undefined && (params.airspeedMps !== undefined || params.flightPathDeg !== undefined);
  return asked && params.scenario !== undefined
    ? trimmedRpm(doc, { scenario: params.scenario, airspeedMps: params.airspeedMps, flightPathDeg: params.flightPathDeg }, ctx)
    : {};
}

const rowLabel = (harmonic: number, blades: number | null): string =>
  harmonic === blades ? `${harmonic}P (blade passing)` : `${harmonic}P`;
const pct = (value: number | null): string => (value === null ? 'n/a' : `${Number(value.toPrecision(4))} %`);
const sig = (value: number): number => Number(value.toPrecision(5));

const AXISYMMETRIC_REASON =
  'inertial-frame whirl rows need the caller to state the rotor is axisymmetric on isotropic supports (axisymmetricRotor true): the forward / backward conversion f_inertial = s f_rot + spin is meaningless for a single blade or a two-bladed rotor';

/** Rows of the entered modes (FLL-D39) of a driven rotor: judged on their own line from the first spun speed like any swept row, a band part below it unknown. */
function enteredRows(
  at: { rotorId: string; harmonic: number; label: string },
  entered: readonly EnteredLine[],
  where: { band: { low: number; high: number } | null; operatingRpm: readonly number[]; caution: string | null },
  threshold: number | undefined,
): Row[] {
  return entered.map((line): Row => {
    const figures = rowFigures(line.entryHz, at.harmonic, where.band, where.operatingRpm, line.curve, where.caution);
    return {
      ...at,
      mode: line.mode,
      entered: true,
      note: enteredNote(line),
      frequencyHz: line.entryHz,
      crossingRpm: figures.crossingRpm,
      minMarginPct: figures.minMarginPct,
      minMarginAtRpm: figures.minMarginAtRpm,
      atOperating: figures.atOperating,
      crossingsRpm: figures.crossingsRpm,
      ...statusOf(figures.minMarginPct, threshold, enteredCoverage(line, where.band, figures.coverage)),
    };
  });
}

/** Rows of the CORIOLIS rotating-frame lines of a driven rotor (blade / rotating-frame forcing at k rpm / 60): judged like any row, no axisymmetry needed. */
function rotatingRows(
  at: { rotorId: string; harmonic: number; label: string },
  lines: {
    eigen: Parameters<typeof whirlFigures>[0];
    lines: Parameters<typeof whirlFigures>[1] | null;
    driven: boolean;
    band: Parameters<typeof whirlFigures>[3];
    operatingRpm: readonly number[];
    caution: string | null;
  },
  threshold: number | undefined,
): Row[] {
  if (lines.lines === null || !lines.driven) return [];
  return whirlFigures(lines.eigen, lines.lines, at.harmonic, lines.band, lines.operatingRpm, lines.caution).map(
    ({ line, frequencyHz, figures }): Row => ({
      ...at,
      mode: line.rank,
      frame: 'rotating',
      source: 'coriolis',
      frequencyHz,
      crossingRpm: figures.crossingRpm,
      minMarginPct: figures.minMarginPct,
      minMarginAtRpm: figures.minMarginAtRpm,
      atOperating: figures.atOperating,
      crossingsRpm: figures.crossingsRpm,
      ...statusOf(figures.minMarginPct, threshold, figures.coverage),
    }),
  );
}

/** Rows of the inertial-frame whirl lines of one rotor and harmonic: fixed-frame excitation (unbalance, airframe) meets them at k rpm / 60; unknown unless the caller states the rotor is axisymmetric. */
function whirlRows(
  at: { rotorId: string; harmonic: number; label: string },
  lines: {
    eigen: Parameters<typeof whirlFigures>[0];
    lines: Parameters<typeof whirlFigures>[1] | null;
    driven: boolean;
    band: Parameters<typeof whirlFigures>[3];
    operatingRpm: readonly number[];
    caution: string | null;
  },
  rule: { axisymmetric: boolean; threshold: number | undefined },
): Row[] {
  if (lines.lines === null || !lines.driven) return [];
  return whirlFigures(lines.eigen, lines.lines, at.harmonic, lines.band, lines.operatingRpm, lines.caution).map(
    ({ line, frequencyHz, figures }): Row => ({
      ...at,
      mode: line.rank,
      frame: 'inertial',
      whirl: line.kind,
      ...backwardNote(line),
      frequencyHz,
      crossingRpm: figures.crossingRpm,
      minMarginPct: figures.minMarginPct,
      minMarginAtRpm: figures.minMarginAtRpm,
      atOperating: figures.atOperating,
      crossingsRpm: figures.crossingsRpm,
      ...(rule.axisymmetric
        ? statusOf(figures.minMarginPct, rule.threshold, figures.coverage)
        : { status: 'unknown' as const, reason: AXISYMMETRIC_REASON }),
    }),
  );
}

/**
 * @affects nothing - read-only; data { rows[], crossings[], rotors[], status, reviewRequired, svg, width, ... }
 * @invariant reads the stored modal results only (state must be solved: a stale or unsolved case is refused); crossing rpm = 60 f / k exactly; margin = |f - k rpm/60| / (k rpm/60);
 *   a row passes only against a caller-given threshold with its source, otherwise it is unknown; a missing rpm band or blade count is unknown, never pass; modal frequencies are taken as rpm-independent unless a solved spin sweep gives f(rpm) (piecewise linear, never extrapolated)
 * @invariant blade count = the rotor record's bladeCount (add_rotor), else the caller's bladeCounts[id] / bladeCount, else unassessed; a caller count that disagrees with a stored one is refused
 * @failure blade count disagreeing with the rotor record -> FLL_BLADE_COUNT_CONFLICT; a spin sweep whose stored tables are incomplete -> FLL_SPIN_RESULTS_MISSING; unknown analysis, non-modal analysis, unsolved / stale / untrusted results, no flight rotors, unknown rotor or scenario, inverted band, threshold without source, failed trim -> rejected with the FLL / FEA code
 */
export const checkRotorResonance = defineCommand({
  name: NAME,
  annotations: { readOnly: true },
  description:
    'Check a rotor against the modes of a SOLVED modal analysis (14 FLL, Campbell diagram): for each rotor of the flight model (add_rotor), each excitation ' +
    'harmonic k (default [1, 2, B]: 1 and 2 per rev plus the blade count B when known, blade passing; pass harmonics for others such as 2B or coaxial orders) and each elastic mode, the crossing speed rpm = 60 f / k when it ' +
    'lies inside the rotor rpm band, and the margin |f_mode - f_exc| / f_exc x 100 % with f_exc = k rpm / 60, at the operating speeds and as the smallest value over ' +
    'the band (0 at a crossing). Reads the stored modal frequencies only (create_analysis modal, solved; unsolved or stale results are refused); rigid-body modes (about 0 Hz) are skipped; ' +
    'frequencies are taken as constant with rpm (no centrifugal stiffening or gyroscopic split: the Campbell mode lines are horizontal) UNLESS the analysis carries a spin sweep (set_modal_spin_sweep, solved): then the mode lines are piecewise linear between the swept speeds (0 and the swept rpm; centrifugal stiffening, still no gyroscopic split), the crossings are the roots of f(rpm) - k rpm / 60 per segment (exact at the sweep points, rows then carry crossingsRpm[]), a band above the last swept speed is not extrapolated (status unknown), and data.sweep names the swept speeds, the rotors the sweep drives (the named rotor; for a sweep given by axis + point the rotors whose axis is parallel within 1 degree and whose hub is within 0.001 rotor diameters of the axis line), notDriven[] with the reason (those keep the unswept constant frequencies and their rows are status unknown with that reason, unless they fail) and tolerances { parallelDeg, onAxis, swapReach, defaulted: true, source: llull heuristic } (not engineering values). Mode lines are TRACKED BY MODE SHAPE: the solve writes the mode shapes of every speed on a sample of at most 2000 mesh nodes (at least 50 per part; every node for beam / shell / plane parts), skipped when their estimated size exceeds the budget, 64 MiB reduced to what the results cap leaves after the unspun modes (data.sweep.tracking.budgetBytes): then the lines are the sorted modes, data.sweep.tracking.method sorted), and adjacent speeds are paired by maximum-total plain MAC (no mass weighting: the mass matrix is not in the results); a Campbell line is one tracked mode, so a mode exchange (even a near-perfect one) is followed and crossings are computed on the tracked lines. A pairing with MAC below macMin (0.8, llull heuristic in data.sweep.tolerances and data.sweep.tracking, which also lists ambiguousSegments[] with nodes, nodeCap, minSamplesPerPart), or with another mode also at or above macMin on the same shape (repeated modes, or equal on the sampled nodes), is ambiguous (the highest extracted mode often is: raise modes above the highest excitation frequency; a beam torsion mode has no nodal translation and is not trackable, named in the reason): the rows of the lines involved are status unknown with the reason, and on that segment, as when the results hold no mode shapes (data.sweep.tracking.method sorted, re-solve), the lines are the sorted frequencies and a row is status unknown, with the reason, where on a sweep segment the harmonic ray runs through the sorted lines at both ends (n_s, n_e lines below it, 0 < n < N) and a hidden pair is credible: the rise R_up = f_(n_e+1)(end) - f_(n_s)(start) and the fall R_down = f_(n_s+1)(start) - f_(n_e)(end) a swapped pair needs are both at most swapReach (2) x the largest sorted-line change on the segment (a swapped pair could then cross the ray unseen; the sorted lines min(n_s, n_e)..max(n_s, n_e)+1 are flagged; separated lines that barely move are not); a row whose covered margin is below the requirement still fails. A spun mode that no unspun line follows (it entered the set with the extraction margin: a lag mode that softened under the stiffened n-th mode) and lies below the highest tracked line is tracked as its own line from the first swept speed and judged in rows with entered true (mode = a label past the unspun mode numbers, note = what it is, data.sweep.tracking.entered[] its line); below its first speed it has no frequency, so a band part there is status unknown with that reason; only when the entered mode itself cannot be tracked (its shape matches an unspun mode at macMin or more, or a pairing is ambiguous) is every row of the rotor status unknown, with the reason (raise modes). GYROSCOPIC sweep (set_modal_spin_sweep gyroscopic true, solved): the rows frame rotating (blade / rotating-frame forcing: k per rev meets a mode at f_rot = k rpm / 60, the harmonics you list apply to it) are judged on the CORIOLIS frequencies ccx prints (source coriolis, rank-sorted per speed with the sorted-line swap-reach caution, no MAC, valid for any structure; the perturbation *FREQUENCY lines have no Coriolis term and would miss the split: a point mass at 3000 rpm has perturbation 138.33 Hz but CORIOLIS 97.155 / 196.955 Hz), starting at the first swept speed like the whirl lines (a band below it is unknown); only when the CORIOLIS result of some speed is unavailable do they fall back to the perturbation lines (source perturbation, caution on every row, data.warnings FLL_SPIN_WHIRL_UNAVAILABLE, reviewRequired), and SEPARATE rows frame inertial are added for the FORWARD and BACKWARD whirl lines of the inertial frame (fixed-frame excitation such as unbalance, 1P; the same harmonic list is applied to them, so read only the harmonics that matter for fixed-frame forcing) plus non-whirling lines (axial, torsional, standing modes), each the n-th lowest frequency of its kind at every swept speed (rank, not tracked by the parent real mode: the complex modes mix the two real modes of a degenerate pair); the inertial rows are status unknown (reason in the row) unless you state axisymmetricRotor true (axisymmetric rotor on isotropic supports; never inferred; reported in data.whirl.axisymmetricRotor), and the SVG then also draws the whirl lines; inertial rows carry whirl forward|backward|none and mode = the rank within the kind; they start at the first swept speed (whirl is not solved at the unspun point: a band below it is not covered, status unknown, so sweep a low speed too); synchronous unbalance (1P) of an isotropic rotor excites forward whirl only, so a backward row at harmonic 1 carries note with that rule (its margin is still judged like any row); data.whirl { frame, lines[] { kind, rank, rpm[], hz[] }, unavailable, backwardRule, tolerances { purityMin, defaulted, source } }; a speed with no whirl (unstable: centrifugal buckling, a complex mode ccx missed, kind counts that change with speed) gives data.warnings FLL_SPIN_WHIRL_UNAVAILABLE (reviewRequired) and the rows use the unsplit mode lines with status unknown. data.warnings[] { code, message, remediation } lists FLL_SPIN_ROTOR_MOVED when the rotor record no longer holds the axis and hub the sweep was set with (reviewRequired; the swept rows of that rotor are status unknown with the warning as reason). The rpm band is the caller rpmBand, else the ' +
    'minRpm..maxRpm of the flight controller commanding the rotor (scenario picks it), else the rotor own constant rpm; the operating speeds are the caller operatingRpm, else the ' +
    'trimmed speed of scenario (trim_flight at airspeedMps / flightPathDeg), else the rotor own rpm when above 0. The blade count is the rotor own bladeCount (add_rotor), else the caller bladeCount ' +
    '(all rotors) or bladeCounts (per rotor id; a value that disagrees with a stored count is refused, FLL_BLADE_COUNT_CONFLICT), else the blade-passing harmonic is listed as unassessed. The required margin is NEVER defaulted: give marginThresholdPct and ' +
    'marginSource (the requirement it comes from); without them every row is status "unknown" (the crossings and margins are still reported). data: { analysisId, rotors[] { ' +
    'rotorId, bandRpm [low, high] | null, bandSource, operatingRpm[], operatingSource, harmonics[], bladeCount | null, bladeCountSource }, rows[] { rotorId, harmonic, label, mode, frequencyHz, ' +
    'crossingRpm | null, minMarginPct, minMarginAtRpm, atOperating[] { rpm, excitationHz, marginPct }, status pass|fail|unknown, reason }, crossings[] (rows with a crossing), ' +
    'unassessed[], threshold { pct, source } | null, status (fail if any row fails, else unknown if any row or rotor is unknown, else pass), reviewRequired, svg, width }. ' +
    'data.svg is the Campbell diagram (rpm against Hz: mode lines, k rpm/60 rays, shaded bands, crossings); with the CLI, `--save campbell.svg` writes it (`.png` rasterizes it). ' +
    'plot false omits it. Read-only.',
  params: z.object({
    analysisId: analysisIdSchema.describe('Id of a MODAL analysis that is solved (state solved in analysis_report).'),
    rotors: z.array(z.string()).min(1).optional().describe('Rotor ids (add_rotor) to check. Default: every rotor of the flight model.'),
    scenario: z
      .string()
      .optional()
      .describe(
        'Flight scenario id (define_flight_scenario): selects the controller whose rpm limits are the band, and the vehicle trimmed for the operating speed when airspeedMps or flightPathDeg is given.',
      ),
    airspeedMps: z
      .number()
      .min(0)
      .max(1000)
      .optional()
      .describe(
        'With scenario: trim_flight airspeed, m/s, to take the operating rpm from the trimmed rotor speeds. Default none: no trim.',
      ),
    flightPathDeg: z
      .number()
      .min(-89)
      .max(89)
      .optional()
      .describe('With scenario: trim flight-path angle, deg (a trim is run when this or airspeedMps is given).'),
    rpmBand: z
      .tuple([z.number().min(0), z.number().positive()])
      .optional()
      .describe('Operating rpm band [low, high] of every checked rotor, overriding the controller / rotor speed. low <= high.'),
    operatingRpm: z
      .array(z.number().positive())
      .optional()
      .describe('Operating speeds in rpm (e.g. hover, cruise) where the margin is also reported; overrides the trim / rotor speed.'),
    harmonics: z
      .array(z.number().int().min(1).max(HARMONIC_LIMIT))
      .optional()
      .describe(
        'Excitation orders k (per-rev multiples). Default [1, 2] plus the blade count B when known ([1, 2, B]); pass the orders that matter (2B, coaxial or gearbox orders) explicitly.',
      ),
    bladeCount: z
      .number()
      .int()
      .min(1)
      .max(HARMONIC_LIMIT)
      .optional()
      .describe(
        "Blades per rotor, for the blade-passing harmonic of every checked rotor that stores no bladeCount (add_rotor); a value that disagrees with a rotor's stored count is refused (FLL_BLADE_COUNT_CONFLICT): use bladeCounts per id in a mixed set.",
      ),
    bladeCounts: z
      .record(z.string(), z.number().int().min(1).max(HARMONIC_LIMIT))
      .optional()
      .describe('Blades per rotor id, for rotors that store no bladeCount; overrides bladeCount for that rotor.'),
    marginThresholdPct: z
      .number()
      .min(0)
      .optional()
      .describe('Required minimum margin, percent. Never defaulted: needs marginSource. Without it every row is unknown.'),
    marginSource: z
      .string()
      .min(1)
      .optional()
      .describe('Where the required margin comes from (standard, customer spec, design rule). Required with marginThresholdPct.'),
    axisymmetricRotor: z
      .boolean()
      .optional()
      .describe(
        'Gyroscopic sweep only: true states that the rotor is axisymmetric on isotropic supports (a shaft with disks), so the forward / backward whirl rows of the inertial frame (fixed-frame excitation such as unbalance) are judged; otherwise those rows are status unknown. Never inferred. Default false.',
      ),
    plot: z.boolean().optional().describe('Draw data.svg (default true).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (
      code: string,
      message: string,
      ids: readonly string[] = [params.analysisId],
      paths: readonly string[] = [],
    ): CommandResult => refuseFll(doc, NAME, code, message, ids, paths);
    const analysis = caseOf(doc, params.analysisId);
    if (analysis === undefined)
      return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${params.analysisId}'`, [params.analysisId], ['analysisId']);
    if (analysis.type !== 'modal') return fail('FLL_NOT_MODAL', `analysis '${params.analysisId}' is ${analysis.type}, not modal`);
    const problem = inputProblem(params);
    if (problem !== null) return fail(problem.code, problem.message, [params.analysisId], problem.paths);
    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    const eigen = trust.resultsArtifact !== null ? eigenReport(analysis, trust.resultsArtifact) : null;
    if (eigen === null || eigen.kind !== 'modal')
      return fail(
        'FLL_MODAL_UNAVAILABLE',
        `the modal results of '${params.analysisId}' are not available (state ${trust.state}${trust.problem === null ? '' : `, ${trust.problem.code}`}): solve the analysis first`,
      );
    const modes = eigen.modes.filter((mode) => Number.isFinite(mode.frequencyHz) && mode.frequencyHz > eigen.rigidBodyHz);
    if (modes.length === 0)
      return fail(
        'FLL_NO_MODES',
        `the modal results hold no elastic mode (frequency above the rigid-body threshold ${eigen.rigidBodyHz} Hz)`,
      );
    const sweep = analysis.spinSweep;
    const trackingRead = sweepTracking(eigen);
    const swept = modeCurves(analysis, eigen, modes, trackingRead.tracking);
    if (typeof swept === 'string')
      return refuseSpin(doc, NAME, 'FLL_SPIN_RESULTS_MISSING', `analysis '${params.analysisId}' has a spin sweep but ${swept}`, [
        params.analysisId,
      ]);
    const curves = swept;
    const whirl = whirlLines(sweep, eigen);
    const whirlSet = asLines(whirl);
    const rotatingSet = asLines(rotatingLines(sweep, eigen));
    const axisymmetric = params.axisymmetricRotor === true;
    const enteredTracking = rotatingSet === null ? trackingRead.tracking : null;
    const whirlUnavailable = whirlUnavailableText(whirl);
    const records = rotorsOfFlightModel(doc, params.scenario, ctx);
    if (typeof records === 'string') return fail('FLL_NO_ROTORS', records);
    const unknown = (params.rotors ?? []).filter((id) => !records.some((rotor) => rotor.id === id));
    if (unknown.length > 0)
      return fail(
        'FLL_ROTOR_UNKNOWN',
        `no rotor ${unknown.map((id) => `'${id}'`).join(', ')} in the flight model`,
        [params.analysisId, ...unknown],
        ['rotors'],
      );
    const rotors = records.filter((rotor) => params.rotors === undefined || params.rotors.includes(rotor.id));
    if (rotors.length === 0) return fail('FLL_NO_ROTORS', 'no rotor selected: nothing to check');
    const driven = drivenRotors(
      doc,
      sweep,
      rotors.map((rotor) => rotor.id),
      ctx,
    );
    const conflicts = rotors.flatMap((rotor) => {
      const given = params.bladeCounts?.[rotor.id] ?? params.bladeCount;
      return rotor.bladeCount !== null && given !== undefined && given !== rotor.bladeCount
        ? [`'${rotor.id}' stores ${rotor.bladeCount} blades, the call gives ${given}`]
        : [];
    });
    if (conflicts.length > 0)
      return fail(
        'FLL_BLADE_COUNT_CONFLICT',
        `blade count disagrees with the flight model: ${conflicts.join('; ')}. Omit bladeCount / bladeCounts for rotors that store one, or change the rotor (add_rotor bladeCount)`,
        [params.analysisId],
        ['bladeCount', 'bladeCounts'],
      );
    const trimmed = operatingTrim(doc, params, ctx);
    if (typeof trimmed === 'string') return fail('FLL_TRIM_FAILED', `trim_flight did not give the operating speeds: ${trimmed}`);
    const threshold = params.marginThresholdPct;
    const baseHarmonics = [...new Set(params.harmonics ?? [1, 2])];
    const rows: Row[] = [];
    const unassessed: { rotorId: string; reason: string }[] = [];
    const bands: { rotorId: string; lowRpm: number; highRpm: number }[] = [];
    const rotorData = rotors.map((rotor) => {
      const band: { low: number; high: number; source: string } | null =
        params.rpmBand !== undefined
          ? { low: params.rpmBand[0], high: params.rpmBand[1], source: 'rpmBand (caller)' }
          : rotor.controllerBand !== null
            ? {
                low: rotor.controllerBand.lowRpm,
                high: rotor.controllerBand.highRpm,
                source: `controller '${rotor.controllerBand.controllerId}' minRpm..maxRpm`,
              }
            : rotor.rpm > 0
              ? { low: rotor.rpm, high: rotor.rpm, source: 'rotor rpm (constant)' }
              : null;
      if (band !== null) bands.push({ rotorId: rotor.id, lowRpm: band.low, highRpm: band.high });
      const trimmedRotor = trimmed[rotor.id];
      const operating: { rpms: number[]; source: string } =
        params.operatingRpm !== undefined
          ? { rpms: [...params.operatingRpm], source: 'operatingRpm (caller)' }
          : trimmedRotor !== undefined
            ? { rpms: [trimmedRotor], source: `trim_flight '${params.scenario ?? ''}'` }
            : rotor.rpm > 0
              ? { rpms: [rotor.rpm], source: 'rotor rpm (constant)' }
              : { rpms: [], source: 'none' };
      const caller = params.bladeCounts?.[rotor.id] ?? params.bladeCount ?? null;
      const blades = rotor.bladeCount ?? caller;
      const bladeSource = rotor.bladeCount !== null ? 'rotor (add_rotor bladeCount)' : caller !== null ? 'caller' : 'none';
      if (blades === null)
        unassessed.push({
          rotorId: rotor.id,
          reason:
            'blade count not stated (add_rotor bladeCount, or bladeCount / bladeCounts here): the blade-passing harmonic is not checked',
        });
      const orders = [...new Set([...baseHarmonics, ...(blades === null ? [] : [blades])])].sort((a, b) => a - b);
      const isDriven = driven.driven.has(rotor.id);
      const rotorCaution = rotorCautionOf(driven.cautions.get(rotor.id), isDriven, whirlUnavailable);
      const entered = enteredFor(isDriven ? enteredTracking : null, eigen, band);
      for (const harmonic of orders) {
        const at = { rotorId: rotor.id, harmonic, label: rowLabel(harmonic, blades) };
        const cautions = trackingCautions(eigen, trackingRead.tracking, harmonic, isDriven ? band : null);
        for (const mode of perturbationModes(modes, rotatingSet, isDriven)) {
          const swept = isDriven ? (curves.get(mode.mode) ?? null) : null;
          const figures = rowFigures(mode.frequencyHz, harmonic, band, operating.rpms, swept, cautions.get(mode.mode) ?? rotorCaution);
          rows.push({
            ...at,
            mode: mode.mode,
            ...perturbationFrame(sweep),
            frequencyHz: mode.frequencyHz,
            crossingRpm: figures.crossingRpm,
            minMarginPct: figures.minMarginPct,
            minMarginAtRpm: figures.minMarginAtRpm,
            atOperating: figures.atOperating,
            crossingsRpm: figures.crossingsRpm,
            ...statusOf(figures.minMarginPct, threshold, figures.coverage),
          });
        }
        appendAll(rows, enteredRows(at, entered, { band, operatingRpm: operating.rpms, caution: rotorCaution }, threshold));
        appendAll(
          rows,
          rotatingRows(
            at,
            { eigen, lines: rotatingSet, driven: isDriven, band, operatingRpm: operating.rpms, caution: rotorCaution },
            threshold,
          ),
        );
        appendAll(
          rows,
          whirlRows(
            at,
            { eigen, lines: whirlSet, driven: isDriven, band, operatingRpm: operating.rpms, caution: rotorCaution },
            { axisymmetric, threshold },
          ),
        );
      }
      return {
        rotorId: rotor.id,
        bandRpm: band === null ? null : [band.low, band.high],
        bandSource: band?.source ?? 'none',
        operatingRpm: operating.rpms,
        operatingSource: operating.source,
        harmonics: orders,
        bladeCount: blades,
        bladeCountSource: bladeSource,
      };
    });
    const crossings = rows.filter((row) => row.crossingRpm !== null);
    const failed = rows.filter((row) => row.status === 'fail');
    const status: Status =
      failed.length > 0
        ? 'fail'
        : rows.length === 0 || rows.some((row) => row.status === 'unknown') || unassessed.length > 0
          ? 'unknown'
          : 'pass';
    const warnings = [...driven.warnings, ...whirlWarnings(whirlUnavailable)];
    const reviewRequired = status !== 'pass' || warnings.length > 0 || trust.resultsArtifact?.binding === 'imported-unbound';
    const drawn = withEnteredLines(enteredTracking, eigen, modes, curves);
    const svg =
      params.plot === false || bands.length === 0
        ? null
        : campbellSvg(
            {
              modes: campbellModes({ rotating: rotatingSet, whirl: whirlSet, axisymmetric }, drawn.modes, drawn.curves),
              harmonics: [...new Set(rows.map((row) => row.harmonic))]
                .sort((a, b) => a - b)
                .map((harmonic) => ({ harmonic, label: `${harmonic}P` })),
              bands,
              crossings: crossingMarks(crossings),
            },
            `Campbell diagram ${params.analysisId}`,
          );
    const data = {
      analysisId: params.analysisId,
      rotors: rotorData,
      modeCount: modes.length,
      rows,
      crossings,
      unassessed,
      threshold: threshold === undefined ? null : { pct: threshold, source: params.marginSource ?? '' },
      status,
      reviewRequired,
      ...sweepReport(
        sweep,
        rotors.map((rotor) => rotor.id),
        driven,
        eigen,
        trackingRead,
      ),
      warnings,
      whirl: whirlData(sweep, whirl, axisymmetric),
      svg,
      width: svg === null ? null : CAMPBELL_WIDTH,
    };
    const worst = rows.reduce<Row | null>(
      (best, row) => (row.minMarginPct !== null && (best === null || row.minMarginPct < (best.minMarginPct ?? Infinity)) ? row : best),
      null,
    );
    const worstText =
      worst === null
        ? ''
        : `; smallest margin ${pct(worst.minMarginPct)} (${worst.rotorId} ${worst.label} mode ${worst.mode} ${sig(worst.frequencyHz)} Hz at ${worst.minMarginAtRpm === null ? 'n/a' : sig(worst.minMarginAtRpm)} rpm; ${worst.crossingsRpm === undefined ? `crossing speed ${sig(crossingRpm(worst.frequencyHz, worst.harmonic))} rpm` : `${worst.crossingsRpm.length} crossing(s) of the swept line in the band`})`;
    const requirement =
      threshold === undefined
        ? '; no margin requirement given: rows are unknown'
        : `; requirement ${threshold} % (${params.marginSource ?? ''})`;
    return report(
      doc,
      `${NAME}: ${status} - ${rotorData.length} rotor(s) x ${modes.length} mode(s), ${rows.length} row(s), ${crossings.length} crossing(s) in the band, ${failed.length} fail${worstText}${requirement}` +
        `${unassessed.length > 0 ? `; ${unassessed.length} rotor(s) without blade count` : ''}; review required: ${reviewRequired}.`,
      data,
    );
  },
});
