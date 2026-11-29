/**
 * `cfd_render` transport (12 CFD TECHNICAL_SPEC M3b): `render_view` of the document with the computed flow drawn over it. The recorded result is
 * read through the same transports the Flow panel uses (`cfd_slice`, `cfd_streamlines`: refused unless trusted and current), their stored files
 * are decoded and projected with the camera `render_view` reports, and the layers are appended to its SVG (`--save view.png` rasterizes it).
 * Composed here, not as a `render_view` overlay kind: a core overlay sees only the document and a point-cloud port, never the result files.
 * The document is never changed; the overlay is drawn over the surface (like the cage / net overlays), not depth-tested.
 */

import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { makeProjector, type Projector } from '@core/commands/render/camera';
import { referenceProvenance } from '@core/commands/render/rendererProvenance';
import { appendBeforeClose } from '@core/commands/render/svg';
import { toMetres } from '@core/model/units';
import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { legend, linesLayer, parseSliceFile, parseStreamlinesFile, sliceLayer, UNIT_OF } from '@aero/index';
import { feaFailure } from '../fea/feaCommon';
import type { NativeDeps } from '../native/fatigueField';
import { cfdFileStore } from './fileStore';
import { runCfdQuery } from './flowQuery';

const TOOL = 'cfd_render';

const fail = (code: string, message: string, ids: readonly string[] = []): FeaToolResult => ({
  ...feaFailure(TOOL, code, message, ids),
  data: { code },
});

interface Queried {
  readonly file: Buffer;
  readonly data: Record<string, unknown>;
}

/** One query through its own transport (trust and staleness refusals included), then its stored file; or the failure. */
async function queried(
  op: 'slice' | 'streamlines',
  params: Record<string, unknown>,
  host: FeaHost,
  deps: NativeDeps,
  signal: AbortSignal | undefined,
): Promise<Queried | FeaToolResult> {
  const result = await runCfdQuery(op, params, host, deps, { signal });
  if (result.isError) return result;
  const data = isRecord(result.data) ? result.data : {};
  const sha = isRecord(data['file']) ? data['file']['sha256'] : undefined;
  const file = typeof sha === 'string' ? cfdFileStore(deps.store.directory).get(sha) : null;
  if (file === null) return fail('CFD_RESULT_MISSING', `the ${op} file the query stored is not in this machine's store: run it again`);
  return { file, data };
}

const isFailure = (value: Queried | FeaToolResult): value is FeaToolResult => 'summary' in value;

/** Why the render params cannot carry an overlay (core's `render_view` draws none on these), or null. */
function perspectiveRefusal(renderParams: Record<string, unknown>): string | null {
  if (renderParams['turntable'] !== undefined) return 'a turntable strip takes no overlay: render one view';
  if (renderParams['projection'] === 'perspective' || renderParams['fovDeg'] !== undefined)
    return 'the overlay needs an orthographic view (no projection perspective / fovDeg)';
  return null;
}

/**
 * @failure caseId missing / neither slice nor streamlines, a turntable, a perspective projection / fovDeg / viewpoint -> CFD_PARAM_INVALID; the query refusals of cfd_slice / cfd_streamlines (CFD_CASE_NOT_FOUND,
 *   CFD_NO_RESULT, CFD_RESULT_MISSING, CFD_RESULT_HASH_MISMATCH, CFD_RESULT_STALE, CFD_SOLVER_MISSING, ...), nothing is rendered; a refused
 *   render_view -> its own error; an undecodable stored file -> CFD_SOLVER_FAILED
 */
export async function runCfdRender(params: unknown, host: FeaHost, deps: NativeDeps, signal?: AbortSignal): Promise<FeaToolResult> {
  const { caseId, slice, streamlines, ...renderParams } = isRecord(params) ? params : ({} as Record<string, unknown>);
  if (typeof caseId !== 'string' || caseId === '') return fail('CFD_PARAM_INVALID', `${TOOL}: caseId is required`);
  if (slice === undefined && streamlines === undefined)
    return fail(
      'CFD_PARAM_INVALID',
      `${TOOL}: give slice and / or streamlines (the params of cfd_slice / cfd_streamlines without caseId)`,
      [caseId],
    );
  for (const [name, value] of [
    ['slice', slice],
    ['streamlines', streamlines],
  ] as const)
    if (value !== undefined && !isRecord(value)) return fail('CFD_PARAM_INVALID', `${TOOL}: ${name} must be an object`, [caseId]);

  const perspective = perspectiveRefusal(renderParams);
  if (perspective !== null) return fail('CFD_PARAM_INVALID', `${TOOL}: ${perspective}`, [caseId]);
  const doc = host.getDoc();
  const sliceAnswer = isRecord(slice) ? await queried('slice', { ...slice, caseId }, host, deps, signal) : undefined;
  if (sliceAnswer !== undefined && isFailure(sliceAnswer)) return sliceAnswer;
  const linesAnswer = isRecord(streamlines) ? await queried('streamlines', { ...streamlines, caseId }, host, deps, signal) : undefined;
  if (linesAnswer !== undefined && isFailure(linesAnswer)) return linesAnswer;
  if (signal?.aborted === true) return fail('CFD_CANCELLED', `${TOOL}: cancelled`, [caseId]);

  const sliceFile = sliceAnswer === undefined ? undefined : parseSliceFile(sliceAnswer.file);
  const linesFile = linesAnswer === undefined ? undefined : parseStreamlinesFile(linesAnswer.file);
  for (const decoded of [sliceFile, linesFile])
    if (typeof decoded === 'string') return fail('CFD_SOLVER_FAILED', `${TOOL}: ${decoded}`, [caseId]);

  const rendered = execute(doc, 'render_view', renderParams, defaultContext());
  if (rendered.rejected === true || !isRecord(rendered.data))
    return { summary: `${TOOL}: ${rendered.summary}`, affected: rendered.affected, isError: true, data: rendered.data };
  const view = rendered.data as {
    svg: string;
    camera: Parameters<typeof makeProjector>[0];
    renderer?: string;
    orthoHalf: number;
    width: number;
    height: number;
  };
  if (view.camera.fovDeg !== undefined)
    return fail(
      'CFD_PARAM_INVALID',
      `${TOOL}: the picture is a perspective view (a saved viewpoint?): the overlay needs an orthographic one`,
      [caseId],
    );
  const project: Projector = makeProjector(view.camera, view.orthoHalf, view.width, view.height);
  const perMetre = 1 / toMetres(doc as Pick<CadDocument, 'units'>, 1);

  const layers: string[] = [];
  const cfd: Record<string, unknown> = { caseId };
  const legends: string[] = [];
  if (sliceFile !== undefined && typeof sliceFile !== 'string' && sliceAnswer !== undefined) {
    const drawn = sliceLayer(sliceFile, project, perMetre);
    appendAll(layers, ['  <g class="cfd-slice" opacity="0.85">', ...drawn.svg, '  </g>']);
    const field = String(isRecord(slice) && typeof slice['field'] === 'string' ? slice['field'] : 'speed');
    if (drawn.range !== null)
      appendAll(legends, legend(`${field}${UNIT_OF[field] ? ` (${UNIT_OF[field]})` : ''}`, drawn.range, view.height, 0));
    cfd['slice'] = { file: sliceAnswer.data['file'], field, cells: drawn.cells, range: drawn.range };
  }
  if (linesFile !== undefined && typeof linesFile !== 'string' && linesAnswer !== undefined) {
    const drawn = linesLayer(linesFile, project, perMetre);
    appendAll(layers, ['  <g class="cfd-streamlines" stroke-width="1.4" stroke-linecap="round" fill="none">', ...drawn.svg, '  </g>']);
    if (drawn.range !== null)
      appendAll(legends, legend('streamline speed (m/s)', drawn.range, view.height, sliceFile === undefined ? 0 : 1));
    cfd['streamlines'] = { file: linesAnswer.data['file'], lines: linesFile.lineCount, segments: drawn.svg.length, range: drawn.range };
  }
  const svg = appendBeforeClose(view.svg, [...layers, '  <g class="cfd-legend">', ...legends, '  </g>'].join('\n'));
  const parts = [sliceFile === undefined ? '' : 'a slice', linesFile === undefined ? '' : 'streamlines'].filter((part) => part !== '');
  return {
    summary: `${TOOL}: ${rendered.summary} Drawn over it: ${parts.join(' and ')} of the recorded result of '${caseId}'.`,
    affected: [caseId],
    isError: false,
    // the provenance of render_view describes ITS svg: over the composed one it is recomputed (a native / viewport picture carries none)
    data: { ...rendered.data, svg, ...(view.renderer === 'reference' ? referenceProvenance(svg) : {}), cfd },
  };
}
