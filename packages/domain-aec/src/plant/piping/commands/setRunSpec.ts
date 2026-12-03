import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed, noop } from '@core/commands/noop';
import type { PipeRun } from '@aec/plant/types';
import { getPiping, refuse, withPiping } from '../model';
import { refuseDerivation, rederive } from '../runUpdate';
import { createSpecLookup, isMiss } from '../specLookup';

/**
 * @affects plant.piping.runs[runId].spec / specRevision (a spec break), the derived parts of the run and of the runs attached to it
 * @invariant the line number never changes: a spec break keeps the line; spec null or the line's own spec (no revision) removes the break; atomic: when the run (or a run
 *   attached to it) cannot derive with the spec nothing changes; an explicit revision (may be a draft) pins the run, else it follows the newest approved revision
 * @failure unknown run -> RTE_UNKNOWN_RUN; unknown spec / revision / catalogue -> RTE_SPEC_UNKNOWN; the spec lacks a part the run needs -> that run's RTE_* code
 */
export const setRunSpec = defineCommand({
  name: 'set_run_spec',
  description:
    'Spec break that keeps the line number (Smart 3D allows several specs on one line): derive one run of a line with another piping spec, e.g. a class 300 section of an otherwise class 150 line. ' +
    'The run is re-derived from that spec (elbows, flanges, gaskets, valves, tees and their catalogue rows), the line keeps its line number and its other runs keep the line spec. ' +
    'A transition between the two specs is yours to model: a reducing flange or a flange pair (insert_inline_component), a rating / size / end-type disagreement at a joint is reported by check_piping (RTE_RATING_MISMATCH ...) ' +
    'and the break itself by RTE_SPEC_BREAK (info). spec null, or the line spec itself, removes the break. revision pins the run to a spec revision (may be a draft; default: it follows the newest approved revision, ' +
    'and approve_pipe_spec pins it like a line). Branches taken off the run later inherit its spec. The PCF header keeps the line spec; every part names its own catalogue key. ' +
    'Atomic: when the run (or one attached to it) cannot derive with the spec nothing changes. Returns data { runId, lineId, lineNumber, spec (the spec the run is derived with), specBreak, specRevision, rederivedRuns }. ' +
    'Refusals: RTE_UNKNOWN_RUN, RTE_SPEC_UNKNOWN, and the RTE_* code of the run that no longer derives. Next: check_piping, piping_takeoff.',
  params: z.object({
    runId: z.string().describe('Run id (affected[0] of route_pipe).'),
    spec: z
      .string()
      .min(1)
      .nullable()
      .describe('Id of the spec the run is derived with (list_pipe_specs); null removes the break (the run follows the line spec).'),
    revision: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Spec revision to pin the run to (may be a draft). Default: the newest approved revision, followed.'),
  }),
  run: (doc, params): CommandResult => {
    const piping = getPiping(doc);
    const run = piping.runs[params.runId];
    if (run === undefined) return refuse(doc, 'set_run_spec', 'RTE_UNKNOWN_RUN', `no pipe run "${params.runId}"`, [], ['runId']);
    const line = piping.lines[run.lineId];
    if (line === undefined)
      return refuse(doc, 'set_run_spec', 'RTE_UNKNOWN_LINE', `run ${run.id} names the missing line "${run.lineId}"`, [run.id], ['runId']);
    const { spec: _spec, specRevision: _pin, ...plain } = run;
    const breaks = params.spec !== null && !(params.spec === line.spec && params.revision === undefined);
    if (breaks) {
      const lookup = createSpecLookup(doc, params.spec as string, params.revision);
      if (isMiss(lookup)) return refuse(doc, 'set_run_spec', lookup.miss, lookup.detail, [run.id, ...lookup.ids], ['spec']);
    }
    const next: PipeRun = breaks
      ? { ...plain, spec: params.spec as string, ...(params.revision === undefined ? {} : { specRevision: params.revision }) }
      : plain;
    if (JSON.stringify(next) === JSON.stringify(run))
      return noop(doc, `set_run_spec: run ${run.id} is already derived with spec ${run.spec ?? line.spec}; no-op.`);
    const stored = withPiping(doc, { ...piping, runs: { ...piping.runs, [run.id]: next } });
    const result = rederive(stored, [run.id]);
    if (!result.ok) return refuseDerivation(doc, 'set_run_spec', result, run.id);
    const derived = result.derivations[run.id];
    const used = next.spec ?? line.spec;
    return {
      ...changed(
        result.document,
        `set_run_spec: run ${run.id} of line ${line.lineNumber} is derived with spec ${used}${derived === undefined ? '' : ` r${derived.spec.revision}`}${breaks ? ' (spec break, line number kept)' : ' (break removed)'}; ${result.runIds.length} run(s) re-derived.`,
        [run.id, ...result.runIds.filter((id) => id !== run.id)],
      ),
      data: {
        runId: run.id,
        lineId: line.id,
        lineNumber: line.lineNumber,
        spec: used,
        specBreak: breaks,
        specRevision: derived?.spec.revision ?? null,
        rederivedRuns: result.runIds,
      },
    };
  },
});
