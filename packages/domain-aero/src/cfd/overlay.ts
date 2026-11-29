/**
 * render_view overlay "cfd" (12 CFD M3b CLI): the stored slice / streamlines files of a recorded result drawn over the picture, read through the
 * host flow-file port. The files are the ones `cfd_slice` / `cfd_streamlines` stored (their `data.file.sha256`); the field, unit and range come from
 * the file and its legend. Orthographic views only (core never calls an overlay in perspective).
 */

import type { CadDocument } from '@core/model/types';
import type { OverlayLayer, OverlayView, RenderOverlay } from '@core/model/renderOverlay';
import { toMetres } from '@core/model/units';
import { appendAll } from '@lib/appendAll';
import { z } from 'zod';
import { caseHashOf, caseOf, cfdSlice } from './caseDoc';
import { legend, linesLayer, sliceLayer, UNIT_OF } from './flowLayers';
import { parseSliceFile, parseStreamlinesFile } from './resultFiles';

const SHA256 = /^[0-9a-f]{64}$/;

const cfdOptions = z.object({
  caseId: z
    .string()
    .min(1)
    .describe('Id of the flow case whose recorded result the files belong to (a case with a trusted, current result is required).'),
  sliceFile: z
    .string()
    .regex(SHA256)
    .optional()
    .describe(
      'sha256 of a stored slice file: `data.file.sha256` of a `cfd_slice` run (the slice colours the plane by the field it was sampled for: speed, p, cp, ux, uy, uz).',
    ),
  streamlinesFile: z
    .string()
    .regex(SHA256)
    .optional()
    .describe('sha256 of a stored streamline file: `data.file.sha256` of a `cfd_streamlines` run (segments coloured by speed).'),
});

const empty = (note: string, extra: Record<string, unknown> = {}): OverlayLayer => ({
  svg: [],
  stats: { entities: [], lines: 0, points: 0, detail: { drawn: 0, note, ...extra } },
});

/** Why the recorded result of `caseId` cannot back an overlay (no case, no result, unverified or stale), or null. */
function resultRefusal(doc: CadDocument, caseId: string): string | null {
  const cfdCase = caseOf(doc, caseId);
  if (cfdCase === undefined) return `none drawn: CFD_CASE_NOT_FOUND, there is no flow case '${caseId}'.`;
  const recorded = Object.hasOwn(cfdSlice(doc).results, caseId) ? cfdSlice(doc).results[caseId] : undefined;
  if (recorded === undefined) return `none drawn: CFD_NO_RESULT, case '${caseId}' has no recorded result (run cfd_solve).`;
  if (!recorded.verified)
    return `none drawn: CFD_NO_RESULT, the result of '${caseId}' is not verified on this machine (run cfd_solve here).`;
  if (recorded.caseHash !== caseHashOf(cfdCase))
    return `none drawn: CFD_RESULT_STALE, case '${caseId}' changed since the solve (run cfd_solve again).`;
  return null;
}

/** Decoded stored file of `sha`, or the reason it is unusable. */
function loadFile<T>(
  view: OverlayView,
  sha: string,
  what: string,
  parse: (bytes: Uint8Array) => T | string,
): { readonly value: T } | { readonly problem: string } {
  const bytes = view.ports?.flowFiles?.get(sha) ?? null;
  if (bytes === null)
    return { problem: `CFD_RESULT_MISSING, the ${what} file ${sha.slice(0, 12)} is not in this machine's store (run cfd_${what} again)` };
  const decoded = parse(bytes);
  return typeof decoded === 'string' ? { problem: `CFD_SOLVER_FAILED, ${decoded}` } : { value: decoded };
}

/**
 * @invariant a pure query of the document, the stored files and the view: the same inputs give the same polygons / segments (fixed stride thinning, no randomness)
 * @invariant no flow-file port, no case, no verified current result, no file option or an unreadable file: nothing is drawn and detail.note names the refusal code (kernel-optional, CPU only)
 * @failure unknown case -> CFD_CASE_NOT_FOUND; no / unverified result -> CFD_NO_RESULT; case changed -> CFD_RESULT_STALE; a file absent from the store -> CFD_RESULT_MISSING; undecodable file -> CFD_SOLVER_FAILED
 */
export const cfdOverlay: RenderOverlay = {
  kind: 'cfd',
  paramsSchema: cfdOptions,
  draw(doc, view): OverlayLayer {
    const parsed = cfdOptions.safeParse(view.options);
    if (!parsed.success) return empty('none drawn: overlayOptions.cfd { caseId, sliceFile and / or streamlinesFile } is required.');
    const { caseId, sliceFile, streamlinesFile } = parsed.data;
    if (view.ports?.flowFiles === undefined || view.ports.flowFiles === null)
      return empty('none drawn: no flow-file port is installed in this host.', { caseId });
    if (sliceFile === undefined && streamlinesFile === undefined)
      return empty('none drawn: give sliceFile and / or streamlinesFile (data.file.sha256 of cfd_slice / cfd_streamlines).', { caseId });
    const refusal = resultRefusal(doc, caseId);
    if (refusal !== null) return empty(refusal, { caseId });
    const slice = sliceFile === undefined ? undefined : loadFile(view, sliceFile, 'slice', parseSliceFile);
    const lines = streamlinesFile === undefined ? undefined : loadFile(view, streamlinesFile, 'streamlines', parseStreamlinesFile);
    const problem = [slice, lines].flatMap((loaded) => (loaded !== undefined && 'problem' in loaded ? [loaded.problem] : []));
    if (problem.length > 0) return empty(`none drawn: ${problem.join('; ')}.`, { caseId });

    const perMetre = 1 / toMetres(doc, 1);
    const height = view.size?.height ?? 600;
    const svg: string[] = [];
    const legends: string[] = [];
    const detail: Record<string, unknown> = { caseId };
    let segments = 0;
    if (slice !== undefined && 'value' in slice) {
      const drawn = sliceLayer(slice.value, view.project, perMetre);
      const field = slice.value.field === '' ? 'speed' : slice.value.field;
      appendAll(svg, [`  <g class="cfd-slice" opacity="${view.dim === true ? 0.3 : 0.85}">`, ...drawn.svg, '  </g>']);
      if (drawn.range !== null)
        appendAll(legends, legend(`${field}${UNIT_OF[field] ? ` (${UNIT_OF[field]})` : ''}`, drawn.range, height, 0));
      detail['slice'] = { file: sliceFile, field, cells: drawn.cells, range: drawn.range };
    }
    if (lines !== undefined && 'value' in lines) {
      const drawn = linesLayer(lines.value, view.project, perMetre);
      segments = drawn.svg.length;
      appendAll(svg, ['  <g class="cfd-streamlines" stroke-width="1.4" stroke-linecap="round" fill="none">', ...drawn.svg, '  </g>']);
      if (drawn.range !== null) appendAll(legends, legend('streamline speed (m/s)', drawn.range, height, slice === undefined ? 0 : 1));
      detail['streamlines'] = { file: streamlinesFile, lines: lines.value.lineCount, segments, range: drawn.range };
    }
    appendAll(svg, ['  <g class="cfd-legend">', ...legends, '  </g>']);
    const cells = slice !== undefined && 'value' in slice ? Number((detail['slice'] as { cells: number }).cells) : 0;
    detail['note'] = `${cells} slice cell(s) and ${segments} streamline segment(s) of the recorded result of '${caseId}' drawn.`;
    const cfdCase = caseOf(doc, caseId);
    const covered = (cfdCase?.entityIds ?? []).filter((id) => Object.hasOwn(doc.entities, id));
    return { svg, stats: { entities: covered, lines: segments, points: cells, detail } };
  },
};
