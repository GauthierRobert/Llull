/**
 * render_view overlay "cfd" (12 CFD M3b CLI): the stored slice / streamlines / surface files of a recorded result drawn over the picture, read through the
 * host flow-file port. The files are the ones `cfd_slice` / `cfd_streamlines` stored (their `data.file.sha256`); the field, unit and range come from
 * the file and its legend. Orthographic views only (core never calls an overlay in perspective).
 */

import type { CadDocument } from '@core/model/types';
import type { OverlayLayer, OverlayView, RenderOverlay } from '@core/model/renderOverlay';
import { toMetres } from '@core/model/units';
import { appendAll } from '@lib/appendAll';
import { z } from 'zod';
import { caseHashOf, caseOf, cfdSlice } from './caseDoc';
import { legend, linesLayer, sliceLayer, UNIT_OF, type Clip } from './flowLayers';
import { parseSliceFile, parseStreamlinesFile, parseSurfaceFile, type SurfaceFile } from './resultFiles';
import { surfaceLayer } from './surfaceLayer';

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
  surfaceFile: z
    .string()
    .regex(SHA256)
    .optional()
    .describe(
      'sha256 of the stored flow surface of the result: `data.file.sha256` of `cfd_surface` (or `data.surfaceFile.sha256` of `cfd_solve`); the body is coloured per triangle by surfaceField.',
    ),
  surfaceField: z
    .enum(['cp', 'p', 'speed'])
    .optional()
    .describe(
      'Surface field to colour by: cp (pressure coefficient, default when the file carries it), p (Pa) or speed (m/s, when the solve wrote it).',
    ),
});

const empty = (note: string, extra: Record<string, unknown> = {}): OverlayLayer => ({
  svg: [],
  stats: { entities: [], lines: 0, points: 0, detail: { drawn: 0, note, ...extra } },
});

/** The recorded result of `caseId` when it can back an overlay, or why not (no case, no result, unverified or stale). */
function recordedResult(doc: CadDocument, caseId: string): { readonly resultsHash: string } | string {
  const cfdCase = caseOf(doc, caseId);
  if (cfdCase === undefined) return `none drawn: CFD_CASE_NOT_FOUND, there is no flow case '${caseId}'.`;
  const recorded = Object.hasOwn(cfdSlice(doc).results, caseId) ? cfdSlice(doc).results[caseId] : undefined;
  if (recorded === undefined) return `none drawn: CFD_NO_RESULT, case '${caseId}' has no recorded result (run cfd_solve).`;
  if (!recorded.verified)
    return `none drawn: CFD_NO_RESULT, the result of '${caseId}' is not verified on this machine (run cfd_solve here).`;
  if (recorded.caseHash !== caseHashOf(cfdCase))
    return `none drawn: CFD_RESULT_STALE, case '${caseId}' changed since the solve (run cfd_solve again).`;
  return { resultsHash: recorded.resultsHash };
}

/** Decoded stored file of `sha` of this `kind` and result, or the reason it is unusable. */
function loadFile<T>(
  view: OverlayView,
  request: {
    readonly sha: string;
    readonly kind: 'slice' | 'streamlines' | 'surface';
    readonly caseId: string;
    readonly resultsHash: string;
  },
  parse: (bytes: Uint8Array) => T | string,
): { readonly value: T } | { readonly problem: string } {
  const { sha, kind, caseId, resultsHash } = request;
  const read = view.ports?.flowFiles?.get(sha);
  if (read === undefined || (!read.ok && read.reason === 'missing'))
    return { problem: `CFD_RESULT_MISSING, the ${kind} file ${sha.slice(0, 12)} is not in this machine's store (run cfd_${kind} again)` };
  if (!read.ok) return { problem: `CFD_FILE_TOO_LARGE, the ${kind} file ${sha.slice(0, 12)} is larger than this host draws` };
  if (!read.owners.some((owner) => owner.kind === kind))
    return {
      problem: `CFD_PARAM_INVALID, file ${sha.slice(0, 12)} was not stored by cfd_${kind}${read.owners.length === 0 ? ' (run it again: its result is not recorded)' : ''}`,
    };
  if (!read.owners.some((owner) => owner.kind === kind && owner.resultsHash === resultsHash))
    return {
      problem: `CFD_RESULT_STALE, file ${sha.slice(0, 12)} belongs to result ${read.owners.map((owner) => owner.resultsHash.slice(0, 12)).join(', ')}, not the current result of '${caseId}' (${resultsHash.slice(0, 12)}): run cfd_${kind} again`,
    };
  const decoded = parse(read.bytes);
  return typeof decoded === 'string' ? { problem: `CFD_SOLVER_FAILED, ${decoded}` } : { value: decoded };
}

/** The surface field to colour by: the asked one, else cp, p, speed in that order; or why there is none. */
function chooseField(file: SurfaceFile, wanted: string | undefined): string | { readonly problem: string } {
  const names = file.fields.map((entry) => entry.name);
  const carried = names.length === 0 ? 'no field' : names.join(', ');
  if (wanted !== undefined)
    return names.includes(wanted) ? wanted : { problem: `CFD_PARAM_INVALID, the surface file carries ${carried}, not ${wanted}` };
  const found = ['cp', 'p', 'speed'].find((name) => names.includes(name));
  return found ?? { problem: `CFD_PARAM_INVALID, the surface file carries ${carried}: none of cp, p, speed` };
}

/**
 * @invariant a pure query of the document, the stored files and the view: the same inputs give the same polygons / segments (fixed stride thinning, no randomness)
 * @invariant no flow-file port, no case, no verified current result, no file option or an unreadable file: nothing is drawn and detail.note names the refusal code (kernel-optional, CPU only)
 * @failure unknown case -> CFD_CASE_NOT_FOUND; no / unverified result -> CFD_NO_RESULT; case changed -> CFD_RESULT_STALE; a file absent from the store -> CFD_RESULT_MISSING; a file above the host cap -> CFD_FILE_TOO_LARGE; a file of another result -> CFD_RESULT_STALE; a surface without the asked field -> CFD_PARAM_INVALID; undecodable file -> CFD_SOLVER_FAILED
 */
export const cfdOverlay: RenderOverlay = {
  kind: 'cfd',
  paramsSchema: cfdOptions,
  draw(doc, view): OverlayLayer {
    const parsed = cfdOptions.safeParse(view.options);
    if (!parsed.success)
      return empty('none drawn: overlayOptions.cfd { caseId, sliceFile, streamlinesFile and / or surfaceFile } is required.');
    const { caseId, sliceFile, streamlinesFile, surfaceFile, surfaceField } = parsed.data;
    if (view.ports?.flowFiles === undefined || view.ports.flowFiles === null)
      return empty('none drawn: no flow-file port is installed in this host.', { caseId });
    if (sliceFile === undefined && streamlinesFile === undefined && surfaceFile === undefined)
      return empty(
        'none drawn: give sliceFile, streamlinesFile and / or surfaceFile (data.file.sha256 of cfd_slice / cfd_streamlines / cfd_surface).',
        { caseId },
      );
    const recorded = recordedResult(doc, caseId);
    if (typeof recorded === 'string') return empty(recorded, { caseId });
    const { resultsHash } = recorded;
    const slice =
      sliceFile === undefined ? undefined : loadFile(view, { sha: sliceFile, kind: 'slice', caseId, resultsHash }, parseSliceFile);
    const lines =
      streamlinesFile === undefined
        ? undefined
        : loadFile(view, { sha: streamlinesFile, kind: 'streamlines', caseId, resultsHash }, parseStreamlinesFile);
    const surface =
      surfaceFile === undefined ? undefined : loadFile(view, { sha: surfaceFile, kind: 'surface', caseId, resultsHash }, parseSurfaceFile);
    const chosen = surface === undefined || 'problem' in surface ? undefined : chooseField(surface.value, surfaceField);
    const problem = [slice, lines, surface, chosen].flatMap((loaded) =>
      loaded !== undefined && typeof loaded === 'object' && 'problem' in loaded ? [loaded.problem] : [],
    );
    if (problem.length > 0) return empty(`none drawn: ${problem.join('; ')}.`, { caseId });

    const perMetre = 1 / toMetres(doc, 1);
    const height = view.size?.height;
    const size = view.size;
    const clip: Clip = {
      ...(view.cutKeep === undefined ? {} : { world: view.cutKeep }),
      ...(size === undefined
        ? {}
        : { screen: ([x, y]: readonly [number, number]) => x >= 0 && x <= size.width && y >= 0 && y <= size.height }),
    };
    const svg: string[] = [];
    const legends: string[] = [];
    const detail: Record<string, unknown> = { caseId };
    let [cells, segments, triangles, rows] = [0, 0, 0, 0];
    if (surface !== undefined && 'value' in surface && typeof chosen === 'string') {
      const drawn = surfaceLayer(surface.value, chosen, view.project, perMetre, clip);
      triangles = drawn.triangles;
      appendAll(svg, [`  <g class="cfd-surface" opacity="${view.dim === true ? 0.3 : 0.9}">`, ...drawn.svg, '  </g>']);
      if (drawn.range !== null) {
        appendAll(legends, legend(`surface ${chosen}${UNIT_OF[chosen] ? ` (${UNIT_OF[chosen]})` : ''}`, drawn.range, height, rows));
        rows += 1;
      }
      detail['surface'] = { file: surfaceFile, field: chosen, triangles, thinned: drawn.thinned, range: drawn.range };
    }
    if (slice !== undefined && 'value' in slice) {
      const drawn = sliceLayer(slice.value, view.project, perMetre, clip);
      const field = slice.value.field === '' ? 'speed' : slice.value.field;
      cells = drawn.cells;
      appendAll(svg, [`  <g class="cfd-slice" opacity="${view.dim === true ? 0.3 : 0.85}">`, ...drawn.svg, '  </g>']);
      if (drawn.range !== null) {
        appendAll(legends, legend(`${field}${UNIT_OF[field] ? ` (${UNIT_OF[field]})` : ''}`, drawn.range, height, rows));
        rows += 1;
      }
      detail['slice'] = { file: sliceFile, field, cells, range: drawn.range };
    }
    if (lines !== undefined && 'value' in lines) {
      const drawn = linesLayer(lines.value, view.project, perMetre, clip);
      segments = drawn.svg.length;
      appendAll(svg, ['  <g class="cfd-streamlines" stroke-width="1.4" stroke-linecap="round" fill="none">', ...drawn.svg, '  </g>']);
      if (drawn.range !== null) appendAll(legends, legend('streamline speed (m/s)', drawn.range, height, rows));
      detail['streamlines'] = { file: streamlinesFile, lines: lines.value.lineCount, segments, range: drawn.range };
    }
    appendAll(svg, ['  <g class="cfd-legend">', ...legends, '  </g>']);
    detail['note'] =
      `${triangles} surface triangle(s), ${cells} slice cell(s) and ${segments} streamline segment(s) of the recorded result of '${caseId}' drawn.`;
    const covered = (caseOf(doc, caseId)?.entityIds ?? []).filter((id) => Object.hasOwn(doc.entities, id));
    return { svg, stats: { entities: covered, lines: segments, points: cells + triangles, detail } };
  },
};
