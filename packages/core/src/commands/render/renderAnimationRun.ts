/** render_animation phases: request checks, motion source, camera + frames, encoding, report. */

import { sha256Hex } from '../../lib/sha256';
import { textToBase64, uint8ArrayToBase64 } from '../../lib/base64';
import { clamp } from '../../lib/clamp';
import { round6 } from '../../lib/compactNumber';
import { encodeApng } from '../../lib/apng';
import type { ParsedFont } from '../../lib/font/font';
import type { CadDocument } from '../../model/types';
import type { MediaEncoder } from '../../model/media';
import type { CommandResult, ExecutionContext } from '../types';
import type { z } from '../schema';
import { report } from '../noop';
import { documentAtKeyframes } from '../../geometry/keyframePose';
import { hexRgb } from './frames';
import { nativeRun, REFERENCE_RENDERER_VERSION, type NativeRun } from './rendererProvenance';
import { surfaceShadingOf } from './surfaceShading';
import { encodeVideo } from './animation/encodeVideo';
import { analyseMotion } from './animation/analysis';
import { buildCameraPlan, resolveCamera, type CameraPlan, type ResolvedCamera } from './animation/cameraPlan';
import { renderAllFrames } from './animation/frameLoop';
import { overlayFont } from './animation/overlayText';
import { animationRejection } from './animation/refusals';
import { buildSheet, cellSize, sheetFrames } from './animation/sheet';
import { clipSource } from './animation/clipSource';
import { keyframeRunSeconds, keyframeSource, keyframesChange } from './animation/keyframeSource';
import { simulationSource } from './animation/simulationSource';
import { replaySource } from './animation/replaySource';
import { withLivePaint } from './animation/livePaint';
import { parseDataTime } from '../../lib/dataTime';
import { keyframeTracksOf } from '../../geometry/keyframePose';
import { stillSource } from './animation/stillSource';
import { sweepSource } from './animation/sweepSource';
import { frameCountOf } from './animation/timeline';
import { plotStripOf, type PlotStrip } from './animation/plotStrip';
import { badgeOf, truthOf, type TruthOutcome } from './animation/truthBadge';
import type { AnimationWarning, MotionFrames, OverlayIds, SourceRefusal } from './animation/types';
import type { renderAnimationParams } from './renderAnimationSchema';

const DEFAULT_FPS = 30;
const DEFAULT_ACCENT = '#ff9f1c';
const DEFAULT_BACKGROUND = '#1a1a2e';
const MAX_FRAMES = 1800;
const MAX_GIF_FPS = 50;
/** Named guard: frames × width × height above this is refused for frames / apng (MOV_RENDER_BUDGET). */
const MAX_TOTAL_PIXELS = 100_000_000;

const hexOf = (rgb: readonly number[]): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

type Params = z.infer<typeof renderAnimationParams>;
type Fail = (
  code: string,
  message: string,
  ids?: readonly string[],
  paths?: readonly string[],
  warnings?: readonly AnimationWarning[],
) => CommandResult;
type Color = [number, number, number];
type Media = NonNullable<ExecutionContext['media']>;
type Raster = NonNullable<ExecutionContext['raster']>;

type Source = Params['source'];

/** Source seconds of the run: `duration`, or for `keyframes` without one the last key time. */
const sourceSeconds = (doc: CadDocument, source: Source): number =>
  source.kind === 'keyframes' ? keyframeRunSeconds(doc, source.duration) : source.duration;

const isResult = (value: object): value is CommandResult => 'document' in value;

interface Output {
  readonly format: NonNullable<Params['format']>;
  readonly askedFps: number;
  readonly fps: number;
  readonly askedWidth: number;
  readonly askedHeight: number;
  readonly width: number;
  /** Frame (scene) height; the canvas is `height + plotPx` tall. */
  readonly height: number;
  /** Plot strip height, px (0: no strip). */
  readonly plotPx: number;
  readonly plotAskedPx: number;
}

const DEFAULT_PLOT_PX = 160;
const MIN_PLOT_PX = 40;
const MAX_PLOT_FRACTION = 0.4;

/** The strip height: asked (default 160), even, within [40, 40 % of the frame height]. */
function plotHeightOf(params: Params, height: number): { plotPx: number; plotAskedPx: number } {
  if (params.overlays?.plot === undefined) return { plotPx: 0, plotAskedPx: 0 };
  const asked = Math.round(params.overlays.plot.heightPx ?? DEFAULT_PLOT_PX);
  const largest = Math.floor((height * MAX_PLOT_FRACTION) / 2) * 2;
  return { plotPx: clamp(Math.round(asked / 2) * 2, Math.min(MIN_PLOT_PX, largest), largest), plotAskedPx: asked };
}

function outputOf(params: Params): Output {
  const format = params.format ?? 'mp4';
  // GIF delays are whole centiseconds and viewers clamp 1 cs to 10 cs: above 50 fps the whole animation is made at 50 fps
  const askedFps = params.fps ?? DEFAULT_FPS;
  const fps = format === 'gif' ? Math.min(askedFps, MAX_GIF_FPS) : askedFps;
  const askedWidth = clamp(Math.round(params.width ?? 1280), 64, 1920);
  const askedHeight = clamp(Math.round(params.height ?? 720), 64, 1080);
  // 4:2:0 needs even sides: an odd mp4 size is rounded down by one
  const width = format === 'mp4' ? askedWidth - (askedWidth % 2) : askedWidth;
  const height = format === 'mp4' ? askedHeight - (askedHeight % 2) : askedHeight;
  return { format, askedFps, fps, askedWidth, askedHeight, width, height, ...plotHeightOf(params, height) };
}

interface Request {
  readonly resolved: Exclude<ResolvedCamera, never>;
  readonly background: Color;
  readonly accent: Color;
}

function checkRequest(doc: CadDocument, params: Params, fail: Fail): Request | CommandResult {
  const resolved = resolveCamera(doc, params.camera ?? {});
  if ('refused' in resolved) return fail(resolved.refused.code, resolved.refused.message, resolved.refused.ids, ['camera']);
  if (params.source.kind === 'still' && (resolved.mode === 'fixed' || resolved.mode === 'viewpoint'))
    return fail(
      'MOV_NO_MOTION',
      'a still source with a fixed camera shows the same picture in every frame: give camera.walkthroughId or camera.orbit',
      [],
      ['camera'],
    );
  if (
    params.source.kind === 'still' &&
    resolved.mode === 'entity' &&
    !keyframeTracksOf(doc).some((track) => track.targetId === resolved.cameraId)
  )
    return fail(
      'MOV_NO_MOTION',
      `a still source with camera '${resolved.cameraId}' shows the same picture in every frame (it has no keyframe track): give camera.walkthroughId or camera.orbit, or add_keyframe on the camera`,
      [resolved.cameraId],
      ['camera'],
    );
  if ((params.overlays?.plot !== undefined || params.overlays?.truth === true) && params.source.kind !== 'simulation')
    return fail(
      'MOV_RENDER_INVALID',
      `overlays.plot and overlays.truth read the simulate_motion drive series and check_motion_truth: they need source kind "simulation" (this is "${params.source.kind}")`,
      [],
      [params.overlays?.plot !== undefined ? 'overlays.plot' : 'overlays.truth'],
    );
  if (params.dataTime !== undefined && parseDataTime(params.dataTime) === null)
    return fail(
      'TWIN_TIME_INVALID',
      `dataTime '${String(params.dataTime)}' is neither ISO-8601 with an explicit offset nor epoch milliseconds`,
      [],
      ['dataTime'],
    );
  const background = hexRgb(params.background ?? DEFAULT_BACKGROUND);
  if (background === null)
    return fail('MOV_RENDER_INVALID', `background "${params.background ?? ''}" is not #rgb or #rrggbb`, [], ['background']);
  const accent = hexRgb(params.overlays?.accent ?? DEFAULT_ACCENT);
  if (accent === null)
    return fail('MOV_RENDER_INVALID', `accent "${params.overlays?.accent ?? ''}" is not #rgb or #rrggbb`, [], ['overlays.accent']);
  return { resolved, background, accent };
}

interface Budget {
  readonly playbackRate: number;
  readonly frames: number;
  readonly media: Media | undefined;
  readonly native: Raster | undefined;
}

function checkBudget(doc: CadDocument, params: Params, out: Output, ctx: ExecutionContext | undefined, fail: Fail): Budget | CommandResult {
  const { source } = params;
  const { format, fps, width } = out;
  const height = out.height + out.plotPx;
  const playbackRate = source.kind === 'simulation' ? (source.playbackRate ?? 1) : 1;
  const frames = frameCountOf(sourceSeconds(doc, source), fps, playbackRate);
  const maxFrames = params.maxFrames ?? MAX_FRAMES;
  if (frames > maxFrames)
    return fail(
      'MOV_FRAME_BUDGET',
      `${frames} frames (${sourceSeconds(doc, source)} s at ${fps} fps, playbackRate ${playbackRate}) exceed maxFrames ${maxFrames}`,
      [],
      ['maxFrames'],
    );
  if ((format === 'frames' || format === 'apng') && frames * width * height > MAX_TOTAL_PIXELS)
    return fail(
      'MOV_RENDER_BUDGET',
      `${frames} frames of ${width}×${height} are ${frames * width * height} pixels (limit ${MAX_TOTAL_PIXELS})`,
      [],
      ['width'],
    );
  const media = format === 'gif' || format === 'mp4' ? (ctx?.media ?? null) : undefined;
  if (media === null)
    return fail(
      'NATIVE_TOOL_MISSING',
      `format "${format}" needs the native video encoder (llull-compute media), which this host does not provide`,
      [],
      ['format'],
    );
  const native = params.renderer === 'native' ? (ctx?.raster ?? null) : undefined;
  if (native === null)
    return fail(
      'NATIVE_TOOL_MISSING',
      'renderer "native" needs the native raster (llull-compute), which this host does not provide',
      [],
      ['renderer'],
    );
  return { playbackRate, frames, media, native };
}

function makeSource(
  doc: CadDocument,
  params: Params,
  ids: OverlayIds,
  ctx: ExecutionContext | undefined,
  budget: Budget,
  fps: number,
): MotionFrames | SourceRefusal {
  const { source } = params;
  const { playbackRate, frames } = budget;
  switch (source.kind) {
    case 'simulation':
      return simulationSource(
        doc,
        { duration: source.duration, timestep: source.timestep, ambientC: source.ambientC, playbackRate, fps, frames },
        ids,
        ctx,
      );
    case 'sweep':
      return sweepSource(
        doc,
        { mode: source.mode, target: source.target, start: source.start, end: source.end, pingPong: source.pingPong === true, fps, frames },
        ids,
      );
    case 'clips':
      return clipSource(doc, { fps, frames }, ids);
    case 'keyframes':
      return keyframeSource(doc, { fps, frames }, ids);
    case 'still':
      return stillSource(doc, { fps, frames }, ids);
    case 'replay':
      return replaySource(doc, { from: source.from, to: source.to, duration: source.duration, fps, frames }, ids, ctx?.timeSeries ?? null);
  }
}

function warningsOf(motion: MotionFrames, plan: CameraPlan, out: Output, textMissing: boolean): AnimationWarning[] {
  const { askedWidth, askedHeight, width, height, askedFps, fps } = out;
  const warnings: AnimationWarning[] = [...motion.warnings, ...plan.warnings];
  if (width !== askedWidth || height !== askedHeight)
    warnings.push({
      code: 'MOV_SIZE_ROUNDED',
      message: `mp4 needs even sides: ${askedWidth}×${askedHeight} rendered as ${width}×${height}`,
    });
  if (fps !== askedFps)
    warnings.push({
      code: 'MOV_GIF_FPS_CLAMPED',
      message: `a GIF cannot show delays under 2 cs (viewers clamp 1 cs to 10 cs): ${askedFps} fps rendered as ${fps} fps`,
    });
  if (textMissing)
    warnings.push({
      code: 'MOV_OVERLAY_TEXT_SKIPPED',
      message: 'no bundled font in this host (ctx.fonts): time labels, readout text, trace names and sheet labels are not drawn',
    });
  return warnings;
}

interface Encoded {
  readonly files: { fileName: string; base64: string }[];
  readonly fileSha256: string | undefined;
  readonly encoder: MediaEncoder | undefined;
}

interface EncodeInput {
  readonly params: Params;
  readonly out: Output;
  readonly frames: number;
  readonly media: Media | undefined;
  readonly pngs: readonly Uint8Array[];
  readonly native: NativeRun | null;
  readonly warnings: readonly AnimationWarning[];
  readonly fail: Fail;
}

function encodeFiles(input: EncodeInput): Encoded | CommandResult {
  const { params, out, frames, media, pngs, native, warnings, fail } = input;
  const { format, width, fps } = out;
  const height = out.height + out.plotPx;
  const videoFormat = format === 'gif' || format === 'mp4' ? format : null;
  const files: { fileName: string; base64: string }[] = [];
  let fileSha256: string | undefined;
  let encoder: MediaEncoder | undefined;
  if (format === 'apng') {
    const apng = encodeApng(pngs, fps);
    if (apng === null) return fail('MOV_ENCODE_FAILED', 'the APNG writer rejected the frames');
    files.push({ fileName: 'animation.apng', base64: uint8ArrayToBase64(apng) });
    if (native === null) fileSha256 = sha256Hex(apng);
  } else if (media !== undefined && videoFormat !== null) {
    const video = encodeVideo(media, { format: videoFormat, width, height, fps, quality: params.quality ?? 'standard', frames }, pngs);
    if (!video.ok) return fail(video.code, video.message, [], ['format'], warnings);
    files.push({ fileName: `animation.${format}`, base64: uint8ArrayToBase64(video.bytes) });
    encoder = video.encoder;
    if (native === null && video.encoder.deterministic) fileSha256 = sha256Hex(video.bytes);
  } else {
    pngs.forEach((png, k) => files.push({ fileName: `frame-${String(k + 1).padStart(4, '0')}.png`, base64: uint8ArrayToBase64(png) }));
  }
  return { files, fileSha256, encoder };
}

interface Delivery {
  readonly doc: CadDocument;
  readonly params: Params;
  readonly out: Output;
  readonly budget: Budget;
  readonly motion: MotionFrames;
  readonly plan: CameraPlan;
  readonly timeline: MotionFrames['timeline'];
  readonly moving: readonly string[];
  readonly warnings: readonly AnimationWarning[];
  readonly encoded: Encoded;
  readonly sheetData: { frames: number[]; columns: number; width: number; height: number } | undefined;
  readonly pngs: readonly Uint8Array[];
  readonly native: NativeRun | null;
  /** `data.truth` and `data.plot` of the run. */
  readonly extras: Readonly<Record<string, unknown>>;
}

function deliver(d: Delivery): CommandResult {
  const { doc, params, out, budget, motion, plan, timeline, moving, warnings, encoded, sheetData, pngs, native, extras } = d;
  const { frames, playbackRate } = budget;
  const { fps, width, format } = out;
  const height = out.height + out.plotPx;
  const { source } = params;
  const base = {
    frames,
    fps,
    videoDurationS: frames / fps,
    sourceDurationS: sourceSeconds(doc, source),
    playbackRate,
    width,
    height,
    format,
    camera: plan.cameraAt(0),
    cameraMode: plan.mode,
    files: encoded.files,
    timeline,
    moving,
    ...(motion.traces.length === 0
      ? {}
      : {
          traces: Object.fromEntries(
            motion.traces.map((trace) => [trace.id, { path: trace.path.map((p) => p.map(round6)), at: trace.at }]),
          ),
        }),
    ...(sheetData === undefined ? {} : { sheet: sheetData }),
    ...extras,
    ...(encoded.encoder === undefined ? {} : { encoder: encoded.encoder }),
    ...(motion.sampleIntervalS === undefined ? {} : { sampleIntervalS: motion.sampleIntervalS }),
    warnings,
  };
  const summary =
    `render_animation: ${frames} frame(s) at ${fps} fps (${+(frames / fps).toFixed(4)} s of video, ${source.kind} ${sourceSeconds(doc, source)} s${playbackRate === 1 ? '' : ` at playbackRate ${playbackRate}`}), ${width}×${height}, ` +
    `${plan.mode} camera, format ${format}; ${moving.length} moving entit${moving.length === 1 ? 'y' : 'ies'}` +
    `${warnings.length === 0 ? '' : `; warnings: ${warnings.map((w) => w.code).join(', ')}`}. Save the files with --save <dir>/ (or --save out.${format === 'frames' ? 'png' : format}).`;
  if (native === null)
    return report(doc, summary, {
      ...base,
      renderer: 'reference',
      rendererVersion: REFERENCE_RENDERER_VERSION,
      frameSha256: pngs.map((png) => sha256Hex(png)),
      ...(encoded.fileSha256 === undefined ? {} : { fileSha256: encoded.fileSha256 }),
    });
  return report(doc, `${summary} (native pictures, no digests)`, { ...base, ...native.result() });
}

/** True when any overlay or the sheet writes text (a missing bundled font is then a warning). */
const needsText = (params: Params, ids: OverlayIds, out: Output): boolean =>
  params.overlays?.time === true ||
  ids.readouts.length > 0 ||
  ids.trace.length > 0 ||
  params.sheet !== undefined ||
  out.plotPx > 0 ||
  params.overlays?.truth === true;

interface PanelInput {
  readonly out: Output;
  readonly motion: MotionFrames;
  readonly font: ParsedFont | null;
  readonly height: number;
  readonly ctx: ExecutionContext | undefined;
}

interface Panels {
  readonly truth: TruthOutcome | null;
  readonly strip: PlotStrip | null;
  readonly warnings: AnimationWarning[];
  /** `data.truth` and `data.plot`. */
  readonly extras: (timeline: MotionFrames['timeline']) => Record<string, unknown>;
}

/** The truth badge (one check_motion_truth run) and the plot strip of the request, with the warning for a clamped strip height and their `data` blocks. */
function drivePanelsOf(doc: CadDocument, params: Params, input: PanelInput): Panels {
  const { out, motion, font, height, ctx } = input;
  const { source } = params;
  const warnings: AnimationWarning[] = [];
  if (out.plotPx > 0 && out.plotPx !== out.plotAskedPx)
    warnings.push({
      code: 'MOV_PLOT_HEIGHT_CLAMPED',
      message: `plot heightPx ${out.plotAskedPx} was set to ${out.plotPx}: even, between min(${MIN_PLOT_PX} px, ${MAX_PLOT_FRACTION * 100} % of the frame height) and ${MAX_PLOT_FRACTION * 100} % of the frame height ${height}`,
    });
  const truth =
    params.overlays?.truth === true && source.kind === 'simulation' ? truthOf(doc, source.duration, source.timestep, ctx) : null;
  const durationS = sourceSeconds(doc, source);
  const strip =
    out.plotPx > 0 && motion.plot !== undefined
      ? plotStripOf({ width: out.width, heightPx: out.plotPx, font, series: motion.plot, durationS })
      : null;
  const extras = (timeline: MotionFrames['timeline']): Record<string, unknown> => ({
    ...(truth === null ? {} : { truth }),
    ...(strip === null
      ? {}
      : {
          plot: {
            heightPx: out.plotPx,
            frameHeightPx: height,
            leftPx: strip.left,
            rightPx: strip.right,
            durationS,
            cursorXPx: timeline.map((entry) => strip.cursorX(entry.tS)),
            quantities: strip.bands,
          },
        }),
  });
  return { truth, strip, warnings, extras };
}

export function runRenderAnimation(doc: CadDocument, params: Params, ctx: ExecutionContext | undefined): CommandResult {
  const fail: Fail = (code, message, ids = [], paths = [], warnings = []) =>
    animationRejection(doc, 'render_animation', code, message, ids, paths, warnings.length === 0 ? undefined : { warnings });
  const { source } = params;
  const out = outputOf(params);
  const { fps, width, height } = out;
  const request = checkRequest(doc, params, fail);
  if (isResult(request)) return request;
  const budget = checkBudget(doc, params, out, ctx, fail);
  if (isResult(budget)) return budget;
  const { frames } = budget;

  const still = source.kind === 'still' || source.kind === 'replay';
  const ids: OverlayIds = {
    trace: params.overlays?.trace ?? [],
    readouts: params.overlays?.readouts ?? [],
    plot: params.overlays?.plot?.quantities ?? [],
  };
  const made = makeSource(doc, params, ids, ctx, budget, fps);
  if ('refused' in made) return fail(made.refused.code, made.refused.message, made.refused.ids, [], made.refused.warnings);
  const motion =
    source.kind === 'replay'
      ? made
      : withLivePaint(made, doc, ctx?.timeSeries ?? null, params.dataTime === undefined ? null : parseDataTime(params.dataTime));

  const analysis = analyseMotion(motion, still ? 1 : frames);
  const motionless = source.kind === 'keyframes' ? !keyframesChange(doc, fps, frames) : analysis.moving.length === 0;
  if (analysis.bounds === null || (!still && motionless))
    return fail(
      'MOV_NO_MOTION',
      `${analysis.bounds === null ? 'there is nothing to draw' : `nothing moves during the ${source.kind} run (every entity keeps its pose in all ${frames} frames)`}`,
      [],
      [],
      motion.warnings,
    );
  const cameraDocumentAt = (frame: number): CadDocument =>
    source.kind === 'keyframes' || source.kind === 'clips'
      ? motion.documentAt(frame)
      : documentAtKeyframes(motion.documentAt(frame), frame / fps);
  const plan = buildCameraPlan(request.resolved, analysis.bounds, width, height, fps, frames, cameraDocumentAt);
  const timeline = plan.moves ? motion.timeline.map((entry, k) => ({ ...entry, camera: plan.cameraAt(k) })) : motion.timeline;
  const colorOverrides =
    params.overlays?.highlight === 'moving' ? Object.fromEntries(analysis.moving.map((id) => [id, hexOf(request.accent)])) : undefined;
  const font: ParsedFont | null = overlayFont(ctx);
  const wantsText = needsText(params, ids, out);
  const panels = drivePanelsOf(doc, params, { out, motion, font, height, ctx });
  const { truth, strip } = panels;
  const warnings = [...warningsOf(motion, plan, out, wantsText && font === null), ...panels.warnings];
  const native = budget.native === undefined ? null : nativeRun(budget.native, 'gpu');
  const picked = params.sheet === undefined ? [] : sheetFrames(frames, params.sheet.every);
  const drawn = renderAllFrames({
    motion,
    frames,
    width,
    height,
    cameraAt: plan.cameraAt,
    cameraMoves: plan.moves,
    bounds: analysis.bounds,
    background: request.background,
    pixels: native?.pixels,
    shading: surfaceShadingOf(doc, ctx),
    colorOverrides,
    font,
    time: params.overlays?.time === true,
    badge: truth === null ? undefined : badgeOf(truth),
    plot: strip === null ? undefined : { strip, heightPx: out.plotPx },
    sheetFrames: new Set(picked),
  });
  if (native !== null) {
    const outcome = native.result();
    if ('code' in outcome) return fail(outcome.code, outcome.message, [], ['renderer']);
  }
  const encoded = encodeFiles({ params, out, frames, media: budget.media, pngs: drawn.pngs, native, warnings, fail });
  if (isResult(encoded)) return encoded;
  encoded.files.push({
    fileName: 'timeline.json',
    base64: textToBase64(JSON.stringify({ fps, playbackRate: budget.playbackRate, frames, timeline })),
  });
  let sheetData: Delivery['sheetData'];
  if (params.sheet !== undefined) {
    const sheet = buildSheet(drawn.cells, cellSize(width, height + out.plotPx), font);
    encoded.files.push({ fileName: 'sheet.png', base64: uint8ArrayToBase64(sheet.png) });
    sheetData = { frames: picked, columns: sheet.columns, width: sheet.width, height: sheet.height };
  }
  return deliver({
    doc,
    params,
    out,
    budget,
    motion,
    plan,
    timeline,
    moving: analysis.moving,
    warnings,
    encoded,
    sheetData,
    pngs: drawn.pngs,
    native,
    extras: panels.extras(timeline),
  });
}
