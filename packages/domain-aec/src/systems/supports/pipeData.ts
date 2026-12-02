/**
 * What a support reads from the pipe it carries (02 RTE runs): the run polyline, the point and leg at a distance along it, the DN there (reducers followed),
 * outside diameter and wall from the line spec's pipe row, insulation thickness and design temperature of the line.
 * @invariant pure; mm; distances corner to corner along the run centreline
 */

import { own, ownValues } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { PipeLine, PipeRun } from '@aec/plant/types';
import { add3, len3, scale3, sub3 } from '@lib/vec3';
import { getPiping, runPoints } from '../../plant/piping/model';
import { dnAfter } from '../../plant/piping/runSizes';
import { createSpecLookup, isMiss } from '../../plant/piping/specLookup';
import { unitVector } from '../shared/linearRoute';

/** A leg is horizontal when its direction is within this of the horizontal plane (|dz| of the unit vector): a numerical tolerance. */
const HORIZONTAL_DZ = 1e-6;

export interface PipeAt {
  readonly run: PipeRun;
  readonly line: PipeLine;
  readonly point: Vec3;
  readonly direction: Vec3;
  readonly leg: number;
  readonly horizontal: boolean;
  readonly dn: number;
  readonly odMm: number;
  readonly wallMm: number;
  readonly insulationMm: number;
  readonly designTempC?: number;
}

/** Start distance of every leg of `run` and its total length. */
export function runStations(run: PipeRun): { points: Vec3[]; starts: number[]; lengthMm: number } {
  const points = runPoints(run);
  const starts: number[] = [0];
  for (let k = 1; k < points.length; k++) starts.push((starts[k - 1] as number) + len3(sub3(points[k] as Vec3, points[k - 1] as Vec3)));
  return { points, starts, lengthMm: starts.at(-1) as number };
}

/** Runs of a pipeline named by line number or line id, or the run itself when `key` is a run id. */
export function runsOf(doc: CadDocument, key: string): PipeRun[] {
  const piping = getPiping(doc);
  const direct = own(piping.runs, key);
  if (direct !== undefined) return [direct];
  const line = own(piping.lines, key) ?? Object.values(piping.lines).find((candidate) => candidate.lineNumber === key);
  if (line === undefined) return [];
  return ownValues(piping.runs, piping.runOrder).filter((run) => run.lineId === line.id);
}

/** The pipe of `run` at `alongMm`, or why it cannot be read (no line, no pipe row in the spec, outside the run). */
export function pipeAt(doc: CadDocument, run: PipeRun, alongMm: number): PipeAt | string {
  const line = getPiping(doc).lines[run.lineId];
  if (line === undefined) return `line ${run.lineId} of run ${run.id} is missing`;
  const { points, starts, lengthMm } = runStations(run);
  if (!(alongMm >= 0 && alongMm <= lengthMm + 1e-6)) return `${alongMm} mm is outside run ${run.id} (${+lengthMm.toFixed(3)} mm)`;
  const index = Math.max(
    0,
    starts.findIndex((_, k) => k + 1 < starts.length && alongMm <= (starts[k + 1] as number) + 1e-9),
  );
  const [from, to] = [points[index] as Vec3, points[index + 1] as Vec3];
  const direction = unitVector(sub3(to, from));
  const distance = alongMm - (starts[index] as number);
  const dn = dnAfter(run, line.dn, index, distance);
  const lookup = createSpecLookup(doc, line.spec);
  const row = isMiss(lookup) ? lookup : lookup.pipe(dn);
  const [od, wall] = isMiss(row) ? [undefined, undefined] : [row.dims['outsideDiameter'], row.dims['wall']];
  if (od === undefined || wall === undefined) return `spec ${line.spec} has no pipe row with outsideDiameter and wall at DN${dn}`;
  return {
    run,
    line,
    point: add3(from, scale3(direction, distance)),
    direction,
    leg: index,
    horizontal: Math.abs(direction[2]) <= HORIZONTAL_DZ,
    dn,
    odMm: od,
    wallMm: wall,
    insulationMm: line.insulation?.thicknessMm ?? 0,
    ...(line.designTempC === undefined ? {} : { designTempC: line.designTempC }),
  };
}
