/**
 * render_view parameters of plant 09 VIS-M4 / VIS-M9: projection, viewpoint and renderer, and the result provenance (reference digest or
 * native picture). Perspective and viewpoint renders are raster-only and draw no orthographic overlays (grid, axes, labels, dimensions).
 */

import type { CadDocument } from '../../model/types';
import type { CommandResult, ExecutionContext } from '../types';
import { z } from '../schema';
import { report } from '../noop';
import { reviewRejection } from '../review/reviewModel';
import { resolveViewSetup } from './viewSetup';
import { nativeNote, nativeRun, referenceProvenance } from './rendererProvenance';
import type { RenderOptions, RenderViewData } from './types';
import type { ViewName } from './camera';
import type { Vec3 } from '../../model/types';

export const viewParams = {
  projection: z
    .enum(['orthographic', 'perspective'])
    .optional()
    .describe(
      '"orthographic" (default) or "perspective" (raster mode only; the eye is placed on the view direction so the scene fits fovDeg). ' +
        'Perspective draws no grid / axes / labels / dimensions and cannot be combined with turntable, isolate or section.',
    ),
  fovDeg: z.number().optional().describe('Perspective vertical field of view in degrees, (0, 180). Default 45 (the viewport).'),
  viewpointId: z
    .string()
    .optional()
    .describe('Render from a saved viewpoint (save_viewpoint): its camera replaces view / direction / target / zoom / projection.'),
  camera: z
    .string()
    .optional()
    .describe(
      'Render from a camera entity (add_camera): perspective, from its position along its aim with its up vector, with the vertical field of view of its focal length and sensor (the image aspect comes from width / height). Replaces view / direction / zoom / projection / fovDeg; not with viewpointId, turntable, isolate or section. Unknown id: SCENE_CAMERA_NOT_FOUND; another kind: SCENE_NOT_A_CAMERA. Depth of field and exposure are not drawn here (render_realistic draws them); lights do not change this render.',
    ),
  renderer: z
    .enum(['reference', 'native'])
    .optional()
    .describe(
      '"native" (default when the host has llull-compute: CLI / desktop app): the scene drawn on the GPU, or on its CPU twin without an adapter: ' +
        'a picture, no svgSha256, data.deterministic false, data.device / version / engine. Raster mode only. Asked for without the binary: NATIVE_TOOL_MISSING. ' +
        '"reference" (default without llull-compute, and for mode "vector" and look "presentation"): the TypeScript raster, deterministic, ' +
        'data.svgSha256 + rendererVersion (use it for anything reproducible).',
    ),
};

interface ViewRequest {
  readonly view?: ViewName | undefined;
  readonly direction?: Vec3 | undefined;
  readonly target?: Vec3 | undefined;
  readonly projection?: 'orthographic' | 'perspective' | undefined;
  readonly fovDeg?: number | undefined;
  readonly viewpointId?: string | undefined;
  readonly camera?: string | undefined;
  readonly renderer?: 'reference' | 'native' | undefined;
  readonly look?: 'engineering' | 'presentation' | undefined;
  readonly turntable?: unknown;
  readonly isolate?: unknown;
  readonly section?: unknown;
}

type Finish = (doc: CadDocument, summary: string, data: RenderViewData) => CommandResult;

export type PreparedView =
  | { readonly perspective: boolean; readonly finish: Finish }
  | { readonly code: string; readonly message: string; readonly paths: readonly string[] };

/**
 * Applies the viewpoint / perspective camera and the native pixel stage to `options` (a fresh object owned by the caller).
 * @failure unknown viewpoint, invalid fov, perspective with vector mode or multi-pass views, native without raster mode or port -> code
 */
export function prepareView(
  doc: CadDocument,
  params: ViewRequest,
  options: RenderOptions,
  width: number,
  height: number,
  ctx: ExecutionContext | undefined,
): PreparedView {
  const setup = resolveViewSetup(doc, { ...params, zoom: options.zoom }, width, height);
  if ('code' in setup)
    return { ...setup, paths: [params.camera !== undefined ? 'camera' : params.viewpointId !== undefined ? 'viewpointId' : 'fovDeg'] };
  const perspective = setup.projection === 'perspective';
  if (perspective && options.mode === 'vector')
    return { code: 'VIS_RENDER_INVALID', message: 'perspective renders are raster-only (omit mode or use "raster")', paths: ['mode'] };
  if (perspective && (params.turntable !== undefined || params.isolate !== undefined || params.section !== undefined))
    return {
      code: 'VIS_RENDER_INVALID',
      message: 'perspective renders cannot be combined with turntable, isolate or section',
      paths: ['projection'],
    };
  if (setup.view !== undefined) options.view = setup.view;
  const data = {
    projection: setup.projection,
    ...(params.viewpointId !== undefined ? { viewpointId: params.viewpointId } : {}),
    ...(params.camera !== undefined ? { cameraId: params.camera } : {}),
  };
  if (params.renderer !== 'native')
    return { perspective, finish: (d, summary, base) => report(d, summary, { ...base, ...data, ...referenceProvenance(base.svg) }) };
  if (options.mode === 'vector')
    return { code: 'VIS_RENDER_INVALID', message: 'the native renderer draws raster mode only (omit mode)', paths: ['renderer'] };
  const port = ctx?.raster ?? null;
  if (port === null)
    return { code: 'NATIVE_TOOL_MISSING', message: 'no native raster (llull-compute) is installed in this host', paths: ['renderer'] };
  const presentation = params.look === 'presentation';
  const native = nativeRun(port, presentation ? 'cpu' : 'gpu', true);
  options.pixels = native.pixels;
  const finish: Finish = (d, summary, base) => {
    const outcome = native.result();
    if ('code' in outcome) return reviewRejection(d, 'render_view', outcome.code, outcome.message, [], ['renderer']);
    const cpuNote = presentation
      ? ' The presentation look is drawn by the native CPU twin (the GPU path draws the engineering look only).'
      : '';
    const note = `${nativeNote(outcome.engine, outcome.device)}${cpuNote}`;
    return report(d, `${summary} ${note}`, { ...base, ...data, ...outcome });
  };
  return { perspective, finish };
}
