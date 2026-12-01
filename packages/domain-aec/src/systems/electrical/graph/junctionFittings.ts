/**
 * Whether the spec of the run a junction sits on has the fitting it needs: `tee`, `cross`, or `reducer` with its length. Runs that meet at an angle (or parallel,
 * or more than four at a point) are always ELC_NO_FITTING: a run turns only inside itself, where the spec bend is placed.
 */

import type { ElectricalSlice } from '../model';
import type { ContainmentGraph } from './containmentGraph';
import type { Junction } from './junctions';

const where = (junction: Junction): string => `${junction.runIds.join(' + ')} at ${junction.point.map((v) => +v.toFixed(1)).join(', ')}`;

/** The reason `junction` cannot be made with its host's spec, or null. */
export function junctionProblem(electrical: ElectricalSlice, junction: Junction): string | null {
  if (junction.kind === 'angle')
    return `runs meet at an angle or in a way no fitting makes (${where(junction)}): continue the run with route_containment from: { run, end } so the spec bend is placed there, or join collinear ends, a tee (3) or a cross (4)`;
  const host = electrical.runs[junction.hostRunId];
  const spec = host === undefined ? undefined : electrical.specs[host.specId];
  if (spec === undefined) return null;
  if (!spec.fittings.includes(junction.kind)) return `spec ${spec.id} has no ${junction.kind} fitting (${where(junction)})`;
  if (junction.kind === 'reducer' && spec.reducerLengthMm === undefined) return `spec ${spec.id} gives no reducerLengthMm`;
  return null;
}

/** The first problem of a junction that involves one of `runIds` (the runs a command just added), with the runs it names, or null. */
export function newRunJunctionProblem(
  electrical: ElectricalSlice,
  graph: ContainmentGraph,
  runIds: ReadonlySet<string>,
): { readonly reason: string; readonly runIds: readonly string[] } | null {
  for (const junction of graph.junctions) {
    if (!junction.runIds.some((id) => runIds.has(id))) continue;
    const reason = junctionProblem(electrical, junction);
    if (reason !== null) return { reason, runIds: junction.runIds };
  }
  return null;
}
