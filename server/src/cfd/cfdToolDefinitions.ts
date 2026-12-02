/**
 * The flow result-query host tools (12 CFD M3a: cfd_stop, cfd_probe, cfd_slice, cfd_streamlines, cfd_surface, cfd_render), declared with
 * `defineHostTool` from the cfd plugin's OWN zod params (`@aero/index`): the protocol may not import a plugin, so the host builds them and
 * injects them into the catalog (`buildHostToolDefinitions(cfdToolDefinitions())`). The plugin's parse of the same objects validates the queries.
 */
import { getCommand } from '@core/commands/registry';
import { z } from '@core/commands/schema';
import type { ParamsSchema } from '@core/commands/types';
import { cfdProbeParams, cfdSliceParams, cfdStreamlinesParams } from '@aero/index';
import { defineHostTool } from '@protocol/hostTool';
import type { ToolDefinition } from '@protocol/tools';

const READ_ONLY = { readOnly: true, idempotent: true } as const;
const INVALID = 'CFD_PARAM_INVALID';

const caseId = z.string().min(1).describe('Id of a flow case with a recorded, current result (create_cfd_case, then cfd_solve).');

const TRUST =
  'Refused unless the recorded result is trusted on this machine and current: CFD_NO_RESULT, CFD_RESULT_MISSING (bundle or field file not in ' +
  'the store), CFD_RESULT_HASH_MISMATCH, CFD_RESULT_STALE (the case or geometry changed since the solve: run cfd_solve again). Never changes the ' +
  'document. Errors also CFD_PARAM_INVALID, CFD_SOLVER_MISSING (no llull-compute), CFD_CANCELLED, CFD_SOLVER_FAILED.';

export const cfdStopTool = defineHostTool({
  name: 'cfd_stop',
  description:
    'Stop the running cfd_solve of a case in this host (the desktop backend for --app, or this CLI process): the llull-compute process tree is ' +
    'killed, every caller waiting for it gets CFD_CANCELLED and NOTHING is recorded (no partial result: the solver writes no checkpoint). ' +
    'Concurrent identical solves share one run; a caller that only stops waiting (Ctrl-C) leaves it running for the others. Errors: ' +
    'CFD_NOT_RUNNING (no solve of the case runs here; data.running lists the ones that do).',
  params: z.object({ caseId: z.string().min(1).describe('Id of the flow case whose running solves are stopped.') }),
  annotations: {},
  invalidCode: INVALID,
});

// Validated by the plugin's own parse of the same object (`parseFlowQuery`), not by `parse` here.
const cfdProbeTool = defineHostTool({
  name: 'cfd_probe',
  description:
    'Sample the recorded flow field of a case at points (world metres): time-averaged velocity (m/s, world axes), speed, gauge pressure (Pa), ' +
    'cp and the speed ratio U / U∞ (uniform inflow: the reference is the free stream), by trilinear interpolation over the fluid cells in the ' +
    'native llull-compute flow-query job; a half model samples the mirror image. miss "solid" (inside a body) or "outside" (outside the ' +
    `domain) per point. ${TRUST}`,
  params: cfdProbeParams,
  annotations: READ_ONLY,
  invalidCode: INVALID,
});

const cfdSliceTool = defineHostTool({
  name: 'cfd_slice',
  description:
    'Sample the recorded flow field of a case on a square plane patch: speed, p, cp or a world velocity component on a regular grid (NaN in ' +
    'bodies and outside the domain), stored content-addressed as an LLSL file for the overlay (data.file.sha256) with the sample count, ' +
    `spacing, patch axes and the value range in data. ${TRUST}`,
  params: cfdSliceParams,
  annotations: READ_ONLY,
  invalidCode: INVALID,
});

const cfdStreamlinesTool = defineHostTool({
  name: 'cfd_streamlines',
  description:
    'Trace streamlines in the recorded flow field of a case from a seed rake (line, plane, sphere or explicit points; at most 4096 seeds): RK4 ' +
    'on the velocity direction with a fixed arc-length step, both directions by default, stopping when a line leaves the domain, enters a body ' +
    '(wall), stagnates (speed < 1e-4 U∞), or reaches maxLengthM / maxSteps; polylines decimated to a quarter cell. Runs on the GPU (wgpu, f32) ' +
    'with device auto / gpu when an adapter exists, else on the CPU (f64, deterministic: identical output on every run). The polylines (world ' +
    'metres, speed per point) are stored content-addressed as an LLST file for the overlay (data.file.sha256); data lists each line (points, ' +
    `length, stop reasons) and the stop counts. ${TRUST}`,
  params: cfdStreamlinesParams,
  annotations: READ_ONLY,
  invalidCode: INVALID,
});

const cfdSurfaceTool = defineHostTool({
  name: 'cfd_surface',
  description:
    'The flow surface of the recorded result of a case: the body triangles with the per-triangle fields the solve wrote (cp, p, and speed when ' +
    'the case asked for it), stored content-addressed as an LLSG file (data.file.sha256) that `render_view overlay=cfd overlayOptions=' +
    '\'{"cfd":{"caseId":"c1","surfaceFile":"<sha256>","surfaceField":"cp"}}\'` colours the body by (legend included) and the desktop Flow panel ' +
    'draws on the model. data = { resultsHash, file { sha256, bytes }, triangles, fields [{ name, min, max }] }. Read-only; no solver runs: the ' +
    'file was stored when cfd_solve finished. Refused like the queries when the result is missing or stale (CFD_NO_RESULT, CFD_RESULT_MISSING ' +
    '(also: solved before surface files existed, or the surface was above the 64 MiB cap), CFD_RESULT_HASH_MISMATCH, CFD_RESULT_STALE). Never changes the document.',
  params: z.object({ caseId }),
  annotations: READ_ONLY,
  invalidCode: INVALID,
});

/** render_view's own schema plus caseId, slice and streamlines (one schema: the registry's, never a copy). */
function withRenderView(own: ParamsSchema): ParamsSchema {
  const base = getCommand('render_view')?.paramsSchema;
  if (base === undefined) throw new Error('cfd_render: render_view is not registered');
  return { ...base, properties: { ...base.properties, ...own.properties }, required: [...base.required, ...own.required] };
}

export const cfdRenderTool = defineHostTool({
  name: 'cfd_render',
  description:
    'render_view of the model with the computed flow drawn over it (the CFD overlay, M3b): a cfd_slice colour patch of the recorded result and / or ' +
    'cfd_streamlines coloured by speed, projected with the camera of the render, a legend (field, unit, min .. max). Give slice and / or streamlines ' +
    "(the params of those tools without caseId); every other param is render_view's (view, width, height, isolate, section, ...). " +
    "The picture is not occluded: the overlay is drawn over the surface. data = render_view's data with the composed svg and data.cfd = { caseId, " +
    'resultsHash, slice?, streamlines? } (file hashes, ranges); save with --save view.png. Refused like the queries when the result is missing or ' +
    `stale: ${TRUST}`,
  params: z.object({
    caseId,
    slice: cfdSliceParams.omit({ caseId: true }).optional().describe('Slice patch to draw (cfd_slice params without caseId).'),
    streamlines: cfdStreamlinesParams
      .omit({ caseId: true })
      .optional()
      .describe('Streamlines to draw (cfd_streamlines params without caseId).'),
  }),
  extendSchema: withRenderView,
  annotations: READ_ONLY,
  invalidCode: INVALID,
});

/** The flow result-query transports, in palette order (`HOST_DEFINED_FLOW_TOOLS` of `@protocol/nativeTools` names them for the toolsets). */
const CFD_QUERY_TOOLS = [cfdStopTool, cfdProbeTool, cfdSliceTool, cfdStreamlinesTool, cfdSurfaceTool, cfdRenderTool] as const;

/** Their catalog entries (read the registry, so call after the plugins are installed). */
export function cfdToolDefinitions(): ToolDefinition[] {
  return CFD_QUERY_TOOLS.map((tool) => tool.definition());
}
