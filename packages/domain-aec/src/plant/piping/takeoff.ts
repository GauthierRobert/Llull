/**
 * Takeoff of derived runs (02 RTE §4 `piping_takeoff`): part counts, pipe pieces with cut lengths, joints, total pipe, centreline length,
 * legs, turns and studs. Pure aggregation over `RunDerivation`s; nothing is stored.
 */

import type { Joint, PipingModel, RoutedPart } from '@aec/plant/types';
import type { DerivationWarning, DerivedBranch, DerivedInline, DerivedLeg, DerivedTurn, RunDerivation } from './deriveTypes';
import { appendAll } from '@lib/appendAll';
import { round6 } from '@lib/compactNumber';

export interface TakeoffRun {
  readonly runId: string;
  readonly derivation: RunDerivation;
}

export interface PipePieceRow {
  readonly id: string;
  readonly runId: string;
  readonly dn: number;
  readonly cutLengthMm: number;
  readonly leg: number;
  readonly catalogueKey: string;
}

export interface Takeoff {
  /** Part counts by takeoff key (`elbow90LR`, `flangeWeldNeck` ...) plus pipePieces, studs and joint counts by kind. */
  readonly counts: Readonly<Record<string, number>>;
  readonly parts: ReadonlyArray<{
    readonly id: string;
    readonly kind: RoutedPart['kind'];
    readonly typeKey: string;
    readonly catalogueKey: string;
    readonly dn: number;
    readonly cutLengthMm?: number;
    readonly angleDeg?: number;
    /** Elbows: arc radius of the centreline (a trimmed elbow's is the 90 degree elbow's; a bend's the bend radius), mm. */
    readonly radiusMm?: number;
    /** Pipe bends: length of pipe in the arc (R x turn), mm: pipe to cut for the bend, not counted in totalPipeMm. Mitres: the sum of the segments. */
    readonly developedLengthMm?: number;
    /** Mitred bends: the cuts (each a shop weld, counted in counts.mitreWelds) and the segment lengths along the centreline (end, interior ..., end), mm. */
    readonly mitreJoints?: number;
    readonly segmentLengthsMm?: readonly number[];
    readonly studs?: number;
    readonly unverified: boolean;
  }>;
  readonly pipePieces: readonly PipePieceRow[];
  readonly joints: readonly Joint[];
  readonly totalPipeMm: number;
  readonly centrelineLengthMm: number;
  readonly legs: ReadonlyArray<DerivedLeg & { readonly runId: string }>;
  readonly turns: ReadonlyArray<DerivedTurn & { readonly runId: string }>;
  /** Valves and reducers as placed (faces, parts) and the branch fittings of the runs. */
  readonly inline: ReadonlyArray<DerivedInline & { readonly runId: string }>;
  readonly branches: readonly DerivedBranch[];
  readonly studs: number;
  readonly warnings: readonly DerivationWarning[];
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
}

export interface InsulationRow {
  readonly lineId: string;
  readonly lineNumber: string;
  readonly code: string;
  readonly thicknessMm: number;
  readonly material: string | null;
  readonly source: 'spec' | 'explicit';
  /** Sum of the cut lengths of the straight pipe pieces of the line's runs (fittings are not counted), mm. */
  readonly pipeLengthMm: number;
  /** Outer surface of the insulation round those pieces: sum of pi x (OD + 2 t) x cut length, m2. */
  readonly outerAreaM2: number;
}

/** Insulation quantities per insulated line over the pipe pieces of `runs` (02 RTE FR-RTE-16); fittings, valves and flanges are not counted. */
export function insulationTakeoff(piping: PipingModel, runs: readonly TakeoffRun[]): InsulationRow[] {
  const rows = new Map<string, { length: number; area: number }>();
  for (const { runId, derivation } of runs) {
    const lineId = piping.runs[runId]?.lineId;
    const insulation = lineId === undefined ? undefined : piping.lines[lineId]?.insulation;
    if (lineId === undefined || insulation === undefined) continue;
    const row = rows.get(lineId) ?? { length: 0, area: 0 };
    for (const part of derivation.parts) {
      if (part.kind !== 'pipe' || part.cutLength === undefined) continue;
      const od = part.dims['outsideDiameter'] ?? 0;
      row.length += part.cutLength;
      row.area += (Math.PI * (od + 2 * insulation.thicknessMm) * part.cutLength) / 1e6;
    }
    rows.set(lineId, row);
  }
  return [...rows.entries()].map(([lineId, row]) => {
    const line = piping.lines[lineId];
    const insulation = line?.insulation;
    return {
      lineId,
      lineNumber: line?.lineNumber ?? lineId,
      code: insulation?.code ?? '',
      thicknessMm: insulation?.thicknessMm ?? 0,
      material: insulation?.material ?? null,
      source: insulation?.source ?? 'explicit',
      pipeLengthMm: round6(row.length),
      outerAreaM2: round6(row.area),
    };
  });
}

export interface TracingRow {
  readonly lineId: string;
  readonly lineNumber: string;
  readonly type: string;
  readonly tracers: number;
  readonly centrelineM: number;
  readonly valves: number;
  readonly flanges: number;
  readonly supports: number;
  /** Allowances in metres per item; null when the line gave none (nothing was added for fittings). */
  readonly allowances: { readonly valveM: number; readonly flangeM: number; readonly supportM: number } | null;
  /** tracers x (centreline + valves x valveM + flanges x flangeM + supports x supportM), metres. */
  readonly tracerLengthM: number;
}

/**
 * Tracer length per traced line (set_heat_tracing): tracers x (centreline + the allowance of each valve, flange and pipe support on its runs).
 * @param supportCounts number of pipe supports carried by each run id
 */
export function tracingTakeoff(
  piping: PipingModel,
  runs: readonly TakeoffRun[],
  supportCounts: Readonly<Record<string, number>>,
): TracingRow[] {
  const rows = new Map<string, { centreline: number; valves: number; flanges: number; supports: number }>();
  for (const { runId, derivation } of runs) {
    const lineId = piping.runs[runId]?.lineId;
    if (lineId === undefined || piping.lines[lineId]?.tracing === undefined) continue;
    const row = rows.get(lineId) ?? { centreline: 0, valves: 0, flanges: 0, supports: 0 };
    row.centreline += derivation.centrelineLengthMm;
    row.valves += derivation.parts.filter((part) => part.kind === 'valve').length;
    row.flanges += derivation.parts.filter((part) => part.kind === 'flange').length;
    row.supports += supportCounts[runId] ?? 0;
    rows.set(lineId, row);
  }
  return [...rows.entries()].flatMap(([lineId, row]) => {
    const line = piping.lines[lineId];
    const tracing = line?.tracing;
    if (line === undefined || tracing === undefined) return [];
    const allowance = tracing.allowances;
    const extra =
      allowance === undefined ? 0 : row.valves * allowance.valveM + row.flanges * allowance.flangeM + row.supports * allowance.supportM;
    return [
      {
        lineId,
        lineNumber: line.lineNumber,
        type: tracing.type,
        tracers: tracing.tracers,
        centrelineM: round6(row.centreline / 1000),
        valves: row.valves,
        flanges: row.flanges,
        supports: row.supports,
        allowances: allowance ?? null,
        tracerLengthM: round6(tracing.tracers * (row.centreline / 1000 + extra)),
      },
    ];
  });
}

const bump = (counts: Record<string, number>, key: string, by = 1): void => {
  counts[key] = (counts[key] ?? 0) + by;
};

const JOINT_KEYS: Readonly<Record<Joint['kind'], string>> = {
  buttWeld: 'buttWelds',
  branchWeld: 'branchWelds',
  socketWeld: 'socketWelds',
  threaded: 'threadedJoints',
  flanged: 'flangedJoints',
  fittingToFitting: 'fittingToFitting',
};

/** Round to micrometres so sums of cut lengths do not print float noise. */

/** The mitre members of a part row: the cuts and the segment lengths (end, interior ..., end) from the part dimensions. */
function mitreRow(part: RoutedPart): { mitreJoints: number; segmentLengthsMm: number[] } | Record<string, never> {
  const joints = part.dims['mitreJoints'];
  if (joints === undefined) return {};
  const end = part.dims['segmentEnd'] ?? 0;
  const interior = part.dims['segmentInterior'] ?? 0;
  return {
    mitreJoints: joints,
    segmentLengthsMm: [round6(end), ...Array.from({ length: joints - 1 }, () => round6(interior)), round6(end)],
  };
}

export function takeoffOf(runs: readonly TakeoffRun[]): Takeoff {
  const counts: Record<string, number> = {};
  for (const key of ['pipePieces', 'buttWelds', 'branchWelds', 'socketWelds', 'threadedJoints', 'flangedJoints', 'fittingToFitting'])
    counts[key] = 0;
  const parts: Takeoff['parts'][number][] = [];
  const pipePieces: PipePieceRow[] = [];
  const joints: Joint[] = [];
  const legs: Array<DerivedLeg & { runId: string }> = [];
  const turns: Array<DerivedTurn & { runId: string }> = [];
  const inline: Array<DerivedInline & { runId: string }> = [];
  const branches: DerivedBranch[] = [];
  const warnings: DerivationWarning[] = [];
  const reasons: string[] = [];
  let totalPipe = 0;
  let centreline = 0;
  let studs = 0;
  for (const { runId, derivation } of runs) {
    for (const part of derivation.parts) {
      if (part.kind === 'pipe') {
        bump(counts, 'pipePieces');
        pipePieces.push({
          id: part.id,
          runId,
          dn: part.dn,
          cutLengthMm: round6(part.cutLength ?? 0),
          leg: part.leg ?? 0,
          catalogueKey: part.catalogueKey,
        });
      } else bump(counts, part.typeKey);
      if (part.dims['mitreWelds'] !== undefined) counts['mitreWelds'] = (counts['mitreWelds'] ?? 0) + part.dims['mitreWelds'];
      studs += part.studs ?? 0;
      parts.push({
        id: part.id,
        kind: part.kind,
        typeKey: part.typeKey,
        catalogueKey: part.catalogueKey,
        dn: part.dn,
        ...(part.cutLength === undefined ? {} : { cutLengthMm: round6(part.cutLength) }),
        ...(part.angleDeg === undefined ? {} : { angleDeg: round6(part.angleDeg) }),
        ...(part.kind === 'elbow' && part.radius !== undefined ? { radiusMm: round6(part.radius) } : {}),
        ...(part.dims['developedLength'] === undefined ? {} : { developedLengthMm: round6(part.dims['developedLength']) }),
        ...mitreRow(part),
        ...(part.studs === undefined ? {} : { studs: part.studs }),
        unverified: part.unverified,
      });
    }
    for (const joint of derivation.joints) {
      bump(counts, JOINT_KEYS[joint.kind]);
      joints.push(joint);
    }
    appendAll(
      legs,
      derivation.legs.map((leg) => ({ ...leg, runId })),
    );
    appendAll(
      turns,
      derivation.turns.map((turn) => ({ ...turn, runId })),
    );
    appendAll(
      inline,
      derivation.inline.map((item) => ({ ...item, runId })),
    );
    appendAll(branches, derivation.branches);
    appendAll(warnings, derivation.warnings);
    appendAll(
      reasons,
      derivation.unverifiedReasons.filter((reason) => !reasons.includes(reason)),
    );
    totalPipe += derivation.totalPipeMm;
    centreline += derivation.centrelineLengthMm;
  }
  counts['studs'] = studs;
  return {
    counts,
    parts,
    pipePieces,
    joints,
    totalPipeMm: round6(totalPipe),
    centrelineLengthMm: round6(centreline),
    legs,
    turns,
    inline,
    branches,
    studs,
    warnings,
    unverified: reasons.length > 0,
    unverifiedReasons: reasons,
  };
}
