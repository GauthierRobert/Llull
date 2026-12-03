/** Entered modes of a spin sweep (14 FLL-D39): a spun mode no unspun line follows, below the highest tracked line, is tracked as its own line from the first spun speed and judged like any row. */

import type { ModalReport } from '../results/eigenReport';
import type { ModeCurve } from './campbellSweep';
import { MAC_MIN, type ModeTracking, type UntrackedPath } from './modeTracking';
import { maxOf } from '@lib/arrayExtrema';

/** One entered mode followed from the first spun speed. `mode` is a label past the unspun mode numbers (rows and the Campbell legend), not a solver mode number. */
export interface EnteredLine {
  readonly mode: number;
  readonly curve: ModeCurve;
  readonly entryRpm: number;
  readonly entryHz: number;
}

export interface EnteredReading {
  readonly lines: readonly EnteredLine[];
  /** Set when an entered mode cannot be tracked (ambiguous entry or pairing): the text every row of the rotor then carries (FLL-D38 behaviour, rows unknown). */
  readonly blocked: string | null;
}

/** Why an entered path cannot be trusted at speeds below `highRpm` (null: no band end), or null when every pairing and its entry are unambiguous. */
function untrackedProblem(path: UntrackedPath, rpm: readonly number[], highRpm: number): string | null {
  if (path.shapeless) return 'its mode shape has no nodal translation (beam torsion), so it cannot be tracked by MAC';
  if (!(path.entryCompetitor < MAC_MIN))
    return `its shape has MAC ${Number(path.entryCompetitor.toPrecision(3))} (at least ${MAC_MIN}) with an unspun mode, so it may be the continuation of a line`;
  const segment = path.mac.findIndex(
    (mac, k) => (rpm[k] ?? Infinity) < highRpm && (!(mac >= MAC_MIN) || !((path.competitor[k] ?? 0) < MAC_MIN)),
  );
  if (segment < 0) return null;
  const [from, to] = [rpm[segment], rpm[segment + 1]];
  return `its pairing on ${from}..${to} rpm has MAC ${Number((path.mac[segment] ?? Number.NaN).toPrecision(3))} (competitor ${Number((path.competitor[segment] ?? Number.NaN).toPrecision(3))}), ambiguous below ${MAC_MIN}`;
}

/**
 * The entered modes: spun modes that no line follows and that lie below the highest tracked line at some speed (a lag mode that softened under the stiffened n-th mode); modes above every line at every speed are not entered.
 * With a band, only those whose first speed below the highest line is under `band.high`. Each is a line from step 1; `blocked` names the first one that cannot be tracked.
 * @invariant a path is trackable when its entry shape has MAC below macMin with every unspun mode and each pairing at a speed under band.high has MAC at or above macMin with no competitor at or above it; the lines it pairs with are judged by their own pairings
 */
export function enteredLines(eigen: ModalReport, tracking: ModeTracking, band: { readonly high: number } | null): EnteredReading {
  const spin = eigen.spin ?? [];
  const rpm = spin.slice(1).map((point) => point.rpm);
  const highest = spin.map((point, step) =>
    step === 0 ? Number.NaN : maxOf(tracking.position.map((path) => point.frequenciesHz[path[step] ?? Number.NaN] ?? Number.NaN)),
  );
  const base = maxOf([0, ...eigen.modes.map((mode) => mode.mode)]);
  const lines: EnteredLine[] = [];
  let blocked: string | null = null;
  for (const path of tracking.untracked) {
    const hz = path.position.map((index, k) => spin[k + 1]?.frequenciesHz[index] ?? Number.NaN);
    const below = hz.findIndex((value, k) => value < (highest[k + 1] ?? Number.NaN));
    const entered = spin[below + 1];
    if (below < 0 || entered === undefined || (band !== null && entered.rpm >= band.high)) continue;
    const problem = hz.every(Number.isFinite)
      ? untrackedProblem(path, rpm, band?.high ?? Infinity)
      : 'its frequency is not a number at some speed';
    if (problem !== null) {
      blocked ??= `a mode entered the set at ${entered.rpm} rpm (${Number((hz[below] ?? Number.NaN).toPrecision(4))} Hz, below the highest tracked line) and is not tracked from 0 rpm: ${problem}, so its crossings are not judged and neither are the lines it may exchange with: raise modes`;
      continue;
    }
    lines.push({ mode: base + lines.length + 1, curve: { rpm, hz }, entryRpm: rpm[0] ?? Number.NaN, entryHz: hz[0] ?? Number.NaN });
  }
  return { lines, blocked };
}

/** Row note of an entered mode: what it is and where it is judged from. */
export const enteredNote = (line: EnteredLine): string =>
  `entered mode (FLL-D39): a spun mode that no unspun line follows, tracked from ${line.entryRpm} rpm (${Number(line.entryHz.toPrecision(4))} Hz); it has no frequency below that speed, so a band part below it is not judged`;

/** Coverage text of an entered row: the band reaching below the entry speed is named as such (the line does not exist there), else the generic coverage of the swept range. */
export function enteredCoverage(
  line: EnteredLine,
  band: { readonly low: number; readonly high: number } | null,
  coverage: string | null,
): string | null {
  const reach = line.curve.rpm[line.curve.rpm.length - 1] ?? 0;
  return band !== null && band.low < line.entryRpm && band.high <= reach
    ? `the rpm band starts at ${band.low} rpm, below ${line.entryRpm} rpm where this entered mode first appears (it has no frequency there): its crossings below that speed are not judged`
    : coverage;
}

/** The modes and swept lines of the Campbell SVG with the entered lines added (none without tracking: `tracking` null); the input map is not changed. */
export function withEnteredLines(
  tracking: ModeTracking | null,
  eigen: ModalReport,
  modes: ModalReport['modes'],
  curves: ReadonlyMap<number, ModeCurve>,
): { readonly modes: ModalReport['modes']; readonly curves: ReadonlyMap<number, ModeCurve> } {
  const lines = enteredFor(tracking, eigen, null);
  return {
    modes: [...modes, ...lines.map((line) => ({ mode: line.mode, frequencyHz: line.entryHz }))],
    curves: new Map([...curves, ...lines.map((line): [number, ModeCurve] => [line.mode, line.curve])]),
  };
}

/** The entered lines of a rotor's band (none without tracking: `tracking` null). */
export const enteredFor = (
  tracking: ModeTracking | null,
  eigen: ModalReport,
  band: { readonly high: number } | null,
): readonly EnteredLine[] => (tracking === null ? [] : enteredLines(eigen, tracking, band).lines);
