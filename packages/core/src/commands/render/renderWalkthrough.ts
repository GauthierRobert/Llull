/**
 * render_walkthrough (plant 09 VIS §4, VIS-M9): the frames of a walkthrough as PNG files, the camera gliding between its viewpoints
 * (eye linear or on a Catmull-Rom spline through the keys, direction / up spherical, fov or view height linear). Reference frames carry a sha256 each (deterministic per
 * rendererVersion); native frames (`renderer: 'native'`, `ctx.raster`) are pictures without digests.
 */

import type { ViewpointCamera } from '../../model/review';
import { withMaterialClassColours } from '../../geometry/materialClasses';
import { sha256Hex } from '../../lib/sha256';
import { uint8ArrayToBase64 } from '../../lib/base64';
import { clamp } from '../../lib/clamp';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import { reviewOf, reviewRejection } from '../review/reviewModel';
import { FRAME_BACKGROUND, hexRgb, renderCameraPng, sceneCenter } from './frames';
import { surfaceShadingOf } from './surfaceShading';
import { withDefaultRenderer } from './defaultRenderer';
import { nativeRun, REFERENCE_RENDERER_VERSION } from './rendererProvenance';
import { rasterScenePixels } from './raster';
import { walkthroughCameraAt } from './walkthroughCamera';
import { lookParams } from './lookParams';
import { PRESENTATION_LOOK_VERSION, resolvePresentation } from './presentationLook';

const MAX_FRAMES = 600;
/** Named guard: frames × width × height above this is refused (VIS_RENDER_BUDGET). */
const MAX_TOTAL_PIXELS = 100_000_000;

/**
 * @affects nothing — read-only; data.files are the PNG frames (`--save dir/`)
 * @invariant frames = floor(duration · fps) + 1; reference frameSha256[i] = sha256 of files[i]
 * @failure unknown walkthrough -> VIS_WALKTHROUGH_NOT_FOUND; frames > maxFrames -> VIS_WALKTHROUGH_INVALID; frames × pixels too large ->
 *   VIS_RENDER_BUDGET; bad background -> VIS_RENDER_INVALID; native without port / failed frame -> NATIVE_TOOL_MISSING / the job code
 */
export const renderWalkthrough = defineCommand({
  name: 'render_walkthrough',
  description:
    'Render a walkthrough (create_walkthrough) to PNG frames: the camera glides between the saved viewpoints (eye linear, direction ' +
    'spherical; path "smooth" bends the eye along a Catmull-Rom spline through the key eyes) at `fps` frames per second; frames = floor(duration × fps) + 1. Solids and sketches only (no grid / axes); solids take the colour of their assigned material class (assign_material_class). data: { frames, ' +
    'fps, durationS, width, height, files: [{ fileName: "frame-0001.png", base64 }] } — save them with `--save dir/`. renderer "native" ' +
    '(default when the host has llull-compute: CLI / desktop) draws each frame on the GPU: no digests, data.deterministic false; ' +
    '"reference" adds frameSha256[] (deterministic per rendererVersion). Errors: VIS_WALKTHROUGH_NOT_FOUND, VIS_WALKTHROUGH_INVALID (more ' +
    'frames than maxFrames), VIS_RENDER_BUDGET, NATIVE_TOOL_MISSING.',
  annotations: { readOnly: true },
  params: z.object({
    id: z.string().describe('Walkthrough id (wt-<n>).'),
    fps: z.number().int().optional().describe('Frames per second, 1..30. Default 10.'),
    width: z.number().optional().describe('Frame width in pixels, clamped to [64, 2000]. Default 640.'),
    height: z.number().optional().describe('Frame height in pixels, clamped to [64, 2000]. Default 360.'),
    maxFrames: z.number().int().optional().describe('Refuse when the walkthrough needs more frames than this (1..600). Default 600.'),
    background: z.string().optional().describe('Frame background "#rrggbb". Default "#1a1a2e".'),
    path: z
      .enum(['linear', 'smooth'])
      .optional()
      .describe(
        'Camera path between keys: "linear" (default; eye straight from key to key) or "smooth" (eye on a Catmull-Rom spline through the key eyes).',
      ),
    renderer: z
      .enum(['reference', 'native'])
      .optional()
      .describe('"native" (GPU frames, no digests; default when the host has llull-compute) or "reference" (digests).'),
    ...lookParams,
  }),
  run: (doc, request, ctx): CommandResult =>
    withDefaultRenderer(request, ctx, (params) => {
      const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
        reviewRejection(doc, 'render_walkthrough', code, message, [params.id], paths);
      const walkthrough = reviewOf(doc).walkthroughs[params.id];
      if (walkthrough === undefined) return fail('VIS_WALKTHROUGH_NOT_FOUND', `no walkthrough '${params.id}'`);
      const cameras = walkthrough.keys.map((key) => reviewOf(doc).viewpoints[key.viewpointId]?.camera);
      if (cameras.some((camera) => camera === undefined)) return fail('VIS_VIEWPOINT_NOT_FOUND', 'a key references a missing viewpoint');
      const fps = clamp(params.fps ?? 10, 1, 30);
      const width = clamp(Math.round(params.width ?? 640), 64, 2000);
      const height = clamp(Math.round(params.height ?? 360), 64, 2000);
      const maxFrames = clamp(params.maxFrames ?? MAX_FRAMES, 1, MAX_FRAMES);
      const seconds = walkthrough.keys.map((key) => key.seconds);
      const durationS = seconds.slice(0, -1).reduce((sum, s) => sum + s, 0);
      const frames = Math.floor(durationS * fps + 1e-9) + 1;
      if (frames > maxFrames)
        return fail('VIS_WALKTHROUGH_INVALID', `${frames} frames (${durationS} s at ${fps} fps) exceed maxFrames ${maxFrames}`, [
          'maxFrames',
        ]);
      if (frames * width * height > MAX_TOTAL_PIXELS)
        return fail('VIS_RENDER_BUDGET', `${frames} frames of ${width}×${height} exceed ${MAX_TOTAL_PIXELS} pixels`, ['width']);
      const background = hexRgb(params.background ?? FRAME_BACKGROUND);
      if (background === null) return fail('VIS_RENDER_INVALID', `background "${params.background ?? ''}" is not #rrggbb`, ['background']);
      const native = params.renderer === 'native' ? (ctx?.raster ?? null) : undefined;
      if (native === null) return fail('NATIVE_TOOL_MISSING', 'no native raster (llull-compute) is installed in this host', ['renderer']);
      const presentation = resolvePresentation(doc, params, null);
      const run = native === undefined ? null : nativeRun(native, presentation.request === null ? 'gpu' : 'cpu');
      const scene = withMaterialClassColours(doc);
      const center = sceneCenter(scene);
      const shading = surfaceShadingOf(scene, ctx);
      const keyCameras = cameras as ViewpointCamera[];
      const files: { fileName: string; base64: string }[] = [];
      const digests: string[] = [];
      for (let i = 0; i < frames; i += 1) {
        const camera = walkthroughCameraAt(keyCameras, seconds, i / fps, params.path ?? 'linear');
        const png = renderCameraPng(scene, camera, width, height, background, center, run?.pixels ?? rasterScenePixels, {
          shading,
          ...(presentation.request === null ? {} : { look: { request: presentation.request, gradient: params.background === undefined } }),
        });
        files.push({ fileName: `frame-${String(i + 1).padStart(4, '0')}.png`, base64: uint8ArrayToBase64(png) });
        if (run === null) digests.push(sha256Hex(png));
      }
      const lookData = presentation.request === null ? {} : { look: 'presentation', lookVersion: PRESENTATION_LOOK_VERSION };
      const base = { id: params.id, frames, fps, durationS, width, height, path: params.path ?? 'linear', files, ...lookData };
      const summary = `Rendered walkthrough ${params.id} "${walkthrough.name}": ${frames} frame(s) at ${fps} fps, ${width}×${height}${presentation.request === null ? '' : ` (look presentation, ${PRESENTATION_LOOK_VERSION})`}${presentation.ignored === '' ? '' : ` ${presentation.ignored}`}`;
      if (run === null)
        return report(doc, `${summary} (reference raster). Save the frames with --save <dir>/.`, {
          ...base,
          renderer: 'reference',
          rendererVersion: REFERENCE_RENDERER_VERSION,
          frameSha256: digests,
        });
      const outcome = run.result();
      if ('code' in outcome) return fail(outcome.code, outcome.message, ['renderer']);
      return report(doc, `${summary} (native ${outcome.engine}, ${outcome.device}; pictures, no digests).`, { ...base, ...outcome });
    }),
});
