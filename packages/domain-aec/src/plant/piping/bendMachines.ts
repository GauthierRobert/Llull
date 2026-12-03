/**
 * Which bending machine can make each pipe bend of a run (S3P-PIP-12, Smart 3D "bend machine data"): a bend (a turn no catalogue elbow fits, `kind: bend`) is made on a
 * machine whose pipe size, wall, radius multiplier and bend angle cover it, with enough straight pipe between two bends (clamp length) and from a pipe end to the first bend
 * (grip length). The straight is the cut length of the pipe piece next to the bend; the clamp length applies when that piece is the whole leg between two bends, any other neighbour is a pipe end (grip length).
 * @invariant pure: reads the derivation and the machine list only; no machine data = no assessment (nothing is assumed)
 */

import type { CadDocument } from '@core/model/types';
import type { BendingMachine } from '@aec/plant/types';
import { getPiping } from './model';
import { deriveRun } from './routeParts';
import type { RunDerivation } from './deriveTypes';

export type BendReason = 'diameter' | 'wall' | 'radius' | 'angle' | 'straight';

export interface BendAssessment {
  readonly partId: string;
  readonly runId: string;
  readonly turnDeg: number;
  readonly radiusMm: number;
  readonly radiusD: number;
  readonly outsideDiameterMm: number;
  readonly wallMm: number | null;
  readonly dn: number;
  /** Shortest straight on each side of the bend (null: no straight to measure, e.g. a standard elbow next to it), mm. */
  readonly straightBeforeMm: number | null;
  readonly straightAfterMm: number | null;
  /** The first machine (list order) that can make the bend, or null. */
  readonly machineId: string | null;
  /** Per machine, why it cannot (empty for the chosen one). */
  readonly rejected: Readonly<Record<string, readonly BendReason[]>>;
  /** True when no machine fails on the bend itself (size, wall, radius, angle) but every candidate lacks straight pipe. */
  readonly straightOnly: boolean;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

function reasonsOf(
  machine: BendingMachine,
  bend: Omit<BendAssessment, 'machineId' | 'rejected' | 'straightOnly'>,
  between: boolean[],
): BendReason[] {
  const reasons: BendReason[] = [];
  if (
    (machine.maxDn !== undefined && bend.dn > machine.maxDn) ||
    (machine.minOdMm !== undefined && bend.outsideDiameterMm < machine.minOdMm) ||
    (machine.maxOdMm !== undefined && bend.outsideDiameterMm > machine.maxOdMm)
  )
    reasons.push('diameter');
  if (
    bend.wallMm !== null &&
    ((machine.minWallMm !== undefined && bend.wallMm < machine.minWallMm) ||
      (machine.maxWallMm !== undefined && bend.wallMm > machine.maxWallMm))
  )
    reasons.push('wall');
  if (bend.radiusD < machine.minRadiusD - 1e-9 || (machine.maxRadiusD !== undefined && bend.radiusD > machine.maxRadiusD + 1e-9))
    reasons.push('radius');
  if (machine.maxAngleDeg !== undefined && bend.turnDeg > machine.maxAngleDeg + 1e-9) reasons.push('angle');
  const sides: ReadonlyArray<readonly [number | null, boolean]> = [
    [bend.straightBeforeMm, between[0] as boolean],
    [bend.straightAfterMm, between[1] as boolean],
  ];
  const short = sides.some(([length, isBetween]) => {
    const need = isBetween ? machine.minStraightBetweenBendsMm : machine.gripLengthMm;
    return length !== null && need !== undefined && length < need - 1e-6;
  });
  if (short) reasons.push('straight');
  return reasons;
}

/** The assessment of every pipe bend (`kind: bend`) of the run; empty without machines. */
export function assessBends(machines: readonly BendingMachine[] | undefined, derivation: RunDerivation, runId: string): BendAssessment[] {
  if (machines === undefined || machines.length === 0) return [];
  const turns = new Map(derivation.turns.map((turn) => [turn.index, turn]));
  const out: BendAssessment[] = [];
  for (const turn of derivation.turns) {
    if (turn.kind !== 'bend') continue;
    const part = derivation.parts.find((candidate) => candidate.id === turn.partId);
    const od = part?.dims['outsideDiameter'];
    if (part === undefined || od === undefined) continue;
    const wall = derivation.parts.find((candidate) => candidate.kind === 'pipe' && candidate.dn === part.dn)?.dims['wall'] ?? null;
    // The straight is the pipe piece next to the bend (cut length); the clamp length applies only when that piece is the whole leg between two bends, any other
    // neighbour (valve, flange, tee, elbow, the pipe end) is a pipe end for the collet (grip length).
    const sideOf = (legIndex: number, farTurn: number, side: 'first' | 'last'): { length: number; between: boolean } => {
      const pieces = derivation.legs.find((candidate) => candidate.index === legIndex)?.cutLengthsMm;
      const piece = pieces === undefined ? undefined : side === 'first' ? pieces[0] : pieces[pieces.length - 1];
      return { length: round3(piece === undefined ? 0 : piece), between: pieces?.length === 1 && turns.get(farTurn)?.kind === 'bend' };
    };
    const before = sideOf(turn.index - 1, turn.index - 1, 'last');
    const after = sideOf(turn.index, turn.index + 1, 'first');
    const base = {
      partId: turn.partId,
      runId,
      turnDeg: round3(turn.turnDeg),
      radiusMm: round3(turn.radius),
      radiusD: round3(turn.radius / od),
      outsideDiameterMm: od,
      wallMm: wall,
      dn: part.dn,
      straightBeforeMm: before.length,
      straightAfterMm: after.length,
    };
    const rejected: Record<string, readonly BendReason[]> = {};
    let machineId: string | null = null;
    for (const machine of machines) {
      const reasons = reasonsOf(machine, base, [before.between, after.between]);
      if (reasons.length === 0) machineId ??= machine.id;
      else rejected[machine.id] = reasons;
    }
    const straightOnly =
      machineId === null && machines.some((machine) => rejected[machine.id]?.every((reason) => reason === 'straight') === true);
    out.push({ ...base, machineId, rejected: machineId === null ? rejected : {}, straightOnly });
  }
  return out;
}

/** The assessments of every bend of the routed runs of `lineId` (runs that do not derive contribute none); empty without machines. */
export function lineBendAssessments(doc: CadDocument, lineId: string): BendAssessment[] {
  const piping = getPiping(doc);
  if (piping.bendingMachines === undefined) return [];
  return piping.runOrder.flatMap((runId) => {
    const run = piping.runs[runId];
    if (run === undefined || run.lineId !== lineId) return [];
    const derived = deriveRun(doc, run);
    return derived.ok ? assessBends(piping.bendingMachines, derived, runId) : [];
  });
}
