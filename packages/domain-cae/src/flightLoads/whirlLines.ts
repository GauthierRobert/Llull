/** Whirl lines of a gyroscopic spin sweep inside check_rotor_resonance (14 FLL-D34): forward / backward / non-whirling lines of the inertial frame, paired by rank within their sense. */

import type { SpinSweep } from '@core/model/spinSweep';
import type { ModalReport } from '../results/eigenReport';
import { WHIRL_TOLERANCES } from '../results/spinWhirl';
import type { ModeCurve } from './campbellSweep';
import type { CampbellInput } from './campbellSvg';
import { spinRemediation } from './spinCodes';
import { rowFigures, type RowFigures } from './rowFigures';
import { trackingCautions } from './sweepData';

export type WhirlKind = 'forward' | 'backward' | 'none';

export interface WhirlLine {
  readonly kind: WhirlKind;
  /** 1-based rank of the line among the lines of its kind (the n-th lowest forward, backward or non-whirling frequency at every speed). */
  readonly rank: number;
  /** Frequency in the inertial frame at the swept speeds (rpm > 0 only: the unspun point has no forward / backward split). */
  readonly curve: ModeCurve;
}

const KINDS: readonly WhirlKind[] = ['forward', 'backward', 'none'];

/** Resonance rule of a backward line (Genta 2005, Lalanne and Ferraris 1998: unbalance is a rotating force turning with the shaft, so for an isotropic rotor and supports it excites forward whirl only). */
const BACKWARD_RULE =
  'backward whirl: synchronous unbalance (1P) of an isotropic rotor on isotropic supports excites forward whirl only, so a 1P crossing of this line is not reached by unbalance; it is excited by a force turning against the spin, by stiffness / inertia anisotropy (a 2P term) and by non-synchronous forcing: the crossing is reported for the harmonics asked and its margin is judged like any other row';

/**
 * The whirl lines of a gyroscopic sweep, or the reason there are none (the caller then falls back to the unsplit mode lines and marks every row unknown).
 * @invariant each line is the n-th lowest inertial frequency of its kind at every swept speed; the number of lines of a kind must be the same at every speed (a mode that changes kind between speeds is not a line)
 * @failure not gyroscopic -> null; a speed without whirl (unstable, missed complex mode, no whirl shapes) or kind counts that change with speed -> text
 */
export function whirlLines(sweep: SpinSweep | undefined, eigen: ModalReport): readonly WhirlLine[] | string | null {
  if (sweep?.gyroscopic !== true) return null;
  const points = (eigen.spin ?? []).filter((point) => point.rpm > 0);
  if (points.length === 0) return 'the stored results hold no swept speed';
  const missing = points.find((point) => point.whirl === undefined);
  if (missing !== undefined) return missing.whirlProblem ?? `no whirl result at ${missing.rpm} rpm`;
  const lines: WhirlLine[] = [];
  for (const kind of KINDS) {
    const perSpeed = points.map((point) =>
      (point.whirl ?? [])
        .filter((mode) => mode.sense === kind)
        .map((mode) => mode.inertialHz)
        .sort((a, b) => a - b),
    );
    const counts = perSpeed.map((list) => list.length);
    if (counts.some((count) => count !== counts[0]))
      return `the number of ${kind} whirl modes changes with speed (${counts.join(', ')} at ${points.map((point) => point.rpm).join(', ')} rpm): a mode changed kind between speeds`;
    for (let rank = 0; rank < (counts[0] ?? 0); rank += 1)
      lines.push({
        kind,
        rank: rank + 1,
        curve: { rpm: points.map((point) => point.rpm), hz: perSpeed.map((list) => list[rank] ?? Number.NaN) },
      });
  }
  return lines;
}

/** Legend text of a whirl line. */
const whirlLabel = (line: WhirlLine): string => `${line.kind === 'none' ? 'non-whirling' : `${line.kind} whirl`} ${line.rank}`;

/** The lines of one kind as a pseudo modal report (rank as mode number, sorted frequencies per speed), so the sorted-line crossing caution of FLL-D27 applies per kind. */
function kindReport(eigen: ModalReport, lines: readonly WhirlLine[], kind: WhirlKind): ModalReport {
  const own = lines.filter((line) => line.kind === kind);
  const [first] = own;
  return {
    ...eigen,
    modes: own.map((line) => ({ mode: line.rank, frequencyHz: line.curve.hz[0] ?? Number.NaN })),
    spin: (first?.curve.rpm ?? []).map((rpm, index) => ({ rpm, frequenciesHz: own.map((line) => line.curve.hz[index] ?? Number.NaN) })),
  };
}

/** The lines of a `whirlLines` result, or null when there are none (not gyroscopic, or the reason text). */
export const asLines = (found: readonly WhirlLine[] | string | null): readonly WhirlLine[] | null =>
  Array.isArray(found) ? (found as readonly WhirlLine[]) : null;

/** Figures of every whirl line against harmonic `harmonic`: the swept line, with the sorted-line crossing caution applied per kind, `rotorCaution` where none stands. */
export function whirlFigures(
  eigen: ModalReport,
  lines: readonly WhirlLine[],
  harmonic: number,
  band: { readonly low: number; readonly high: number } | null,
  operatingRpm: readonly number[],
  rotorCaution: string | null,
): readonly { readonly line: WhirlLine; readonly frequencyHz: number; readonly figures: RowFigures }[] {
  const cautions = new Map(KINDS.map((kind) => [kind, trackingCautions(kindReport(eigen, lines, kind), null, harmonic, band)]));
  return lines.map((line) => {
    const frequencyHz = line.curve.hz[0] ?? Number.NaN;
    return {
      line,
      frequencyHz,
      figures: rowFigures(frequencyHz, harmonic, band, operatingRpm, line.curve, cautions.get(line.kind)?.get(line.rank) ?? rotorCaution),
    };
  });
}

const COLORS: Readonly<Record<WhirlKind, string>> = { forward: '#c0392b', backward: '#2c6fbb', none: '#1b7f3b' };

/** The whirl lines as the mode lines of the Campbell SVG: legend text and a colour per kind. */
const whirlSvgModes = (
  lines: readonly WhirlLine[],
): readonly { mode: number; frequencyHz: number; label: string; color: string; curve: { rpm: number; hz: number }[] }[] =>
  lines.map((line, index) => ({
    mode: index + 1,
    frequencyHz: line.curve.hz[0] ?? 0,
    label: `${whirlLabel(line)} (inertial frame)`,
    color: COLORS[line.kind],
    curve: line.curve.rpm.map((rpm, point) => ({ rpm, hz: line.curve.hz[point] ?? 0 })),
  }));

export interface WhirlData {
  readonly frame: string;
  /** The caller's statement (axisymmetricRotor): the inertial rows are judged only when true. */
  readonly axisymmetricRotor: boolean;
  readonly lines: readonly {
    readonly kind: WhirlKind;
    readonly rank: number;
    readonly rpm: readonly number[];
    readonly hz: readonly number[];
  }[];
  readonly unavailable: string | null;
  readonly backwardRule: string;
  readonly tolerances: typeof WHIRL_TOLERANCES;
}

/** The `note` field of a backward-whirl row (the resonance rule), nothing for the others. */
export const backwardNote = (line: WhirlLine): { note?: string } => (line.kind === 'backward' ? { note: BACKWARD_RULE } : {});

/** Why the whirl lines are unavailable, as the caution text of the rows that fall back to the unsplit mode lines; null when they are available or the sweep is not gyroscopic. */
export const whirlUnavailableText = (found: readonly WhirlLine[] | string | null): string | null =>
  typeof found === 'string'
    ? `FLL_SPIN_WHIRL_UNAVAILABLE: the gyroscopic sweep gives no whirl lines (${found}); the rows use the unsplit mode lines`
    : null;

/** `frame: 'rotating'` of the rows of the mode lines of a gyroscopic sweep (they stay judged against the rotating-frame k/rev excitation); nothing for other sweeps. */
export const rotatingFrame = (sweep: SpinSweep | undefined): { frame?: 'rotating' } =>
  sweep?.gyroscopic === true ? { frame: 'rotating' } : {};

/** `data.warnings` entry of unavailable whirl lines. */
export const whirlWarnings = (text: string | null): readonly { code: string; message: string; remediation: string }[] =>
  text === null ? [] : [{ code: 'FLL_SPIN_WHIRL_UNAVAILABLE', message: text, remediation: spinRemediation('FLL_SPIN_WHIRL_UNAVAILABLE') }];

/** Mode lines of the Campbell SVG: the (swept) mode lines, plus the inertial whirl lines when `lines` is given (the caller stated an axisymmetric rotor). */
export function campbellModes(
  lines: readonly WhirlLine[] | null,
  axisymmetric: boolean,
  modes: ModalReport['modes'],
  curves: ReadonlyMap<number, ModeCurve>,
): CampbellInput['modes'] {
  const own = modes.map((mode) => {
    const curve = curves.get(mode.mode);
    return curve === undefined ? mode : { ...mode, curve: curve.rpm.map((rpm, index) => ({ rpm, hz: curve.hz[index] ?? 0 })) };
  });
  return lines === null || !axisymmetric
    ? own
    : [...own, ...whirlSvgModes(lines).map((line) => ({ ...line, mode: line.mode + modes.length }))];
}

/** `data.whirl` of check_rotor_resonance: null for a sweep that is not gyroscopic. */
export function whirlData(
  sweep: SpinSweep | undefined,
  found: readonly WhirlLine[] | string | null,
  axisymmetricRotor: boolean,
): WhirlData | null {
  if (sweep?.gyroscopic !== true) return null;
  const lines = asLines(found);
  return {
    frame: 'inertial (fixed-frame excitation; valid for an axisymmetric rotor on isotropic supports)',
    axisymmetricRotor,
    lines: (lines ?? []).map((line) => ({ kind: line.kind, rank: line.rank, rpm: line.curve.rpm, hz: line.curve.hz })),
    unavailable: typeof found === 'string' ? found : null,
    backwardRule: BACKWARD_RULE,
    tolerances: WHIRL_TOLERANCES,
  };
}
