/** Applies the look parameters of a render request to its options and reports what the result carries (VIZ1-a). */

import type { CadDocument } from '../../model/types';
import type { RenderOptions } from './types';
import { type LookParams, PRESENTATION_LOOK_VERSION, resolvePresentation } from './presentationLook';
import { SUPERSAMPLE_MAX_PIXELS, supersampleFor } from './rasterScene';

export interface LookSetup {
  /** Summary sentences about the look. */
  readonly notes: string[];
  /** Fields of `data` (empty for the engineering look). */
  readonly data: { readonly look?: 'presentation'; readonly lookVersion?: string };
  /** The sentence a frame-composing command appends to its summary: the look (presentation only) and the ignored input (unknown accent ids, accent parameters with the engineering look). */
  readonly summary: string;
  /** True for the presentation look: the figure has no grid or axes unless asked for. */
  readonly figure: boolean;
}

/**
 * Resolves `params` and sets `options.look` (and no caption) for the presentation look.
 * @failure presentation with vector mode -> { code: 'VIS_RENDER_INVALID' }
 */
export function setupLook(
  doc: CadDocument,
  params: LookParams & { readonly mode?: 'raster' | 'vector' | undefined },
  highlightIds: ReadonlySet<string> | null,
  options: RenderOptions,
  size: { readonly width: number; readonly height: number },
): LookSetup | { readonly code: string; readonly message: string; readonly paths: readonly string[] } {
  const { request, notes, ignored } = resolvePresentation(doc, params, highlightIds);
  if (request === null) return { notes, data: {}, summary: ignored === '' ? '' : ` ${ignored}`, figure: false };
  if (params.mode === 'vector')
    return { code: 'VIS_RENDER_INVALID', message: 'look "presentation" draws raster mode only (omit mode)', paths: ['look'] };
  options.look = request;
  options.caption = false;
  if (supersampleFor(size.width, size.height) === 1)
    notes.push(
      `Above ${SUPERSAMPLE_MAX_PIXELS} pixels the render is not supersampled: ambient occlusion and outlines are drawn at the output resolution.`,
    );
  return {
    notes,
    data: { look: 'presentation', lookVersion: PRESENTATION_LOOK_VERSION },
    summary: ` Look presentation (${PRESENTATION_LOOK_VERSION}).${ignored === '' ? '' : ` ${ignored}`}`,
    figure: true,
  };
}
