/** Looking at a simulated pose without a screen (render_motion): runs simulate_motion and draws the mechanism at chosen times. */

import { round6 } from '../../lib/compactNumber';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { failer, report } from '../noop';
import { escapeXml } from '../../lib/escapeXml';
import { clamp } from '../../lib/clamp';
import type { Quaternion, Vec3 } from '../../model/vectors';
import { documentAtPose, eulerDegOf, pointAtPose, posesAtTime, type BodyPoseAt } from '../../geometry/bodyPose';
import { springSvg } from '../../geometry/springDrawing';
import { GROUND, createDynamicsModel } from '../../model/dynamics';
import { boundsOfPoints, mergeBounds, type Bounds } from '../../geometry/bounds';
import { computeSceneSnapshot } from '../inspect/scene';
import type { ViewName } from './camera';
import { makeProjector } from './camera';
import { renderDocument } from './scene';
import { lookParams } from './lookParams';
import { setupLook } from './lookSetup';
import { resolveRenderOptions } from './options';
import { surfaceShadingOf } from './surfaceShading';
import { extractSvgInner, r2, svgDocument } from './svg';
import { maxOf } from '../../lib/arrayExtrema';

/** The part of simulate_motion's `data` (detail 'poses') this command reads. */
interface MotionSimulation {
  readonly samples: number;
  readonly poses?: { readonly times: number[]; readonly bodies: Record<string, { position: Vec3[]; orientation: Quaternion[] }> };
}

const MAX_FRAMES = 12;
const DEFAULT_FRAMES = 4;
const MAX_COLUMNS = 4;
const TRACE_COLORS = ['#ffd24a', '#4ad8ff', '#ff6fa8', '#8dff6f'] as const;
const LABEL_HEIGHT = 22;
const CELL_CLIP = 'motion-cell';

const formatTime = (time: number): string => `t = ${+time.toFixed(3)} s`;
const roundVec = (v: Vec3): Vec3 => [round6(v[0]), round6(v[1]), round6(v[2])];

/** `count` times evenly spaced from 0 to `duration`, both ends included (one frame = the start). */
const evenTimes = (count: number, duration: number): number[] =>
  Array.from({ length: count }, (_, i) => (count === 1 ? 0 : (duration * i) / (count - 1)));

/** World end points (document units) of every point spring in the pose `poses`: an end rides on its body, a ground end stays. */
function springEnds(doc: CadDocument, poses: Readonly<Record<string, BodyPoseAt>>): Record<string, { a: Vec3; b: Vec3 }> {
  const place = (body: string, point: Vec3): Vec3 => {
    const pose = body === GROUND ? undefined : poses[body];
    return pose === undefined ? point : pointAtPose(point, pose);
  };
  return Object.fromEntries(
    Object.values(doc.dynamics?.springs ?? {}).map((spring) => [
      spring.id,
      { a: place(spring.bodyA, spring.pointA), b: place(spring.bodyB, spring.pointB) },
    ]),
  );
}

/**
 * @affects nothing — read-only; returns data { svg, width, height, view, duration, samples, frames[{ time, bodies{ id: { position, rotationDeg } }, springs?{ id: { a, b, length } } }], trace? }
 * @invariant frames are clipped to their cell (empty grid cells stay blank); the input document is never changed: frames render a copy whose rigid-body member entities are moved to the simulated pose
 * @invariant frames sit at the requested instants (interpolated between samples, shortest-arc per step): sampleRate must resolve less than pi of body rotation per sample step
 * @failure no physics engine, no rigid bodies, simulation refused or failed, times outside 0..duration, unknown trace body id, invalid camera, with `flightScenario`: unknown or refused scenario (run_flight's reason, e.g. FLT_SCENARIO_UNKNOWN / FLT_DIVERGED), no run_flight registered, `times` past the flight duration -> no-op with the reason
 */
export const renderMotion = defineCommand({
  name: 'render_motion',
  annotations: { readOnly: true },
  description:
    'SEE a simulated mechanism: runs the physics simulation (same engine and parameters as simulate_motion / plot_simulation) and renders ' +
    'the rigid bodies at chosen instants as a grid of frames, each labelled "t = 0.25 s", so crank rotation, piston travel or a pendulum swing ' +
    'can be checked without a screen. Pick instants with `times` (seconds, at most 12) or `frames` (N evenly spaced instants from 0 to ' +
    'the duration, both included; default 4). Every frame uses the same camera, so motion reads directly. `trace` draws the centre-of-mass ' +
    'path of the named rigid bodies (e.g. the coupler or the end-effector) over all samples, with a dot at the current position. ' +
    "With a site context (set_site_context) the frames carry the sun's shadows and, with groundElevation, the ground plane, fitted to the bounds of all frames so it does not move. " +
    'Camera as render_view: `view` or `direction`. Returns data.svg (the grid), data.width/height, and data.frames[{ time, bodies{ bodyId: ' +
    '{ position (centre of mass, document units), rotationDeg (Euler XYZ degrees from the start pose) } } }] to read numbers. Frames show ' +
    'the requested instants exactly (poses are interpolated between recorded samples; data.frames[].time is the requested time). With the CLI, `llull render_motion … --save m.png` writes a PNG ' +
    'rasterized from data.svg (--save m.svg writes the SVG itself; if rasterizing fails the .svg is saved instead and the CLI reply shows data.svg as a short placeholder). Point springs (add_spring) are drawn as green zig-zag coils between their attachment points, which ride on their bodies ' +
    '(data.frames[].springs gives the end points and length). `flightScenario` replays a flown scenario (define_flight_scenario, controller in the loop, as run_flight) instead of simulate_motion: the frames are the vehicle in flight over the scenario duration. Read-only; needs the physics engine like simulate_motion.',
  params: z.object({
    times: z
      .array(z.number().min(0))
      .min(1)
      .max(MAX_FRAMES)
      .optional()
      .describe('Instants to draw, in seconds from the start (1 to 12 values, each within 0..duration). Overrides `frames`.'),
    frames: z
      .number()
      .int()
      .min(1)
      .max(MAX_FRAMES)
      .optional()
      .describe(
        'Number of evenly spaced instants from 0 to the duration, both included (1..12). Default 4. Ignored when `times` is given.',
      ),
    trace: z
      .union([z.string(), z.array(z.string())])
      .optional()
      .describe('Rigid body id (or ids, at most 4) whose centre-of-mass path is drawn across all samples, e.g. the coupler or the piston.'),
    view: z
      .enum(['top', 'bottom', 'front', 'back', 'left', 'right', 'iso'])
      .optional()
      .describe(
        'Camera as render_view: "iso" (default), "top", "bottom", "front", "back", "left", "right". Planar mechanisms read best face-on.',
      ),
    direction: vec3('Custom viewing direction [x, y, z] from the scene toward the camera (Z-up); overrides `view`.').optional(),
    width: z.number().optional().describe('Width of ONE frame in pixels, clamped to [64, 2000]. Default 420.'),
    height: z.number().optional().describe('Height of ONE frame in pixels, clamped to [64, 2000]. Default 320.'),
    flightScenario: z
      .string()
      .optional()
      .describe(
        "Id of a flight scenario (define_flight_scenario): replay the run_flight of it (controller in the loop) instead of simulate_motion. The duration is the scenario's; `timestep` / `sampleRate` are as run_flight.",
      ),
    duration: z
      .number()
      .positive()
      .max(600)
      .optional()
      .describe('Simulated seconds. Default: the largest of `times`, else 5. Ignored with `flightScenario` (its own duration).'),
    timestep: z.number().min(1e-5).max(0.01).optional().describe('Integration step in seconds; default as simulate_motion.'),
    sampleRate: z
      .number()
      .positive()
      .optional()
      .describe(
        'Recorded samples per second (the trace is drawn through these; frames are interpolated between them). Default as simulate_motion; raise it for a smoother trace.',
      ),
    ...lookParams,
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = failer(doc, 'render_motion');
    const dynamics = doc.dynamics ?? createDynamicsModel();
    if (Object.keys(dynamics.bodies).length === 0) return fail('the document has no rigid bodies (add_rigid_body); nothing to draw');
    const traced = params.trace === undefined ? [] : typeof params.trace === 'string' ? [params.trace] : params.trace;
    const unknown = traced.filter((id) => dynamics.bodies[id] === undefined);
    if (unknown.length > 0) return fail(`unknown rigid body id(s) in trace: ${unknown.join(', ')}`);
    if (traced.length > TRACE_COLORS.length) return fail(`trace names ${traced.length} bodies; at most ${TRACE_COLORS.length}`);
    const resolved = resolveRenderOptions(doc, { direction: params.direction });
    if ('error' in resolved) return fail(resolved.error);
    const presentation = setupLook(doc, params, null, resolved.options, { width: 1, height: 1 });
    if ('code' in presentation) return fail(presentation.message);
    const flown = params.flightScenario !== undefined;
    const requested = params.duration ?? (params.times !== undefined ? Math.max(1e-3, maxOf(params.times)) : 5);
    const late = (params.times ?? []).filter((time) => time > requested + 1e-9);
    if (late.length > 0 && !flown) return fail(`times ${late.join(', ')} exceed the duration ${requested} s`);
    const commandName = flown ? 'run_flight' : 'simulate_motion';
    const source = ctx?.registry(commandName);
    if (source === undefined) return fail(`${commandName} is not registered (the dynamics plugin is not installed)`);
    const timing = {
      ...(params.timestep !== undefined ? { timestep: params.timestep } : {}),
      ...(params.sampleRate !== undefined ? { sampleRate: params.sampleRate } : {}),
    };
    const run = flown
      ? source.run(doc, { scenario: params.flightScenario, detail: 'poses', ...timing }, ctx)
      : source.run(doc, { duration: requested, detail: 'poses', ...timing }, ctx);
    const sim = run.data as MotionSimulation | undefined;
    if (sim === undefined) return fail(run.summary.replace(new RegExp(`^${commandName}:\\s*`), 'the simulation did not run — '));
    const poses = sim.poses;
    if (poses === undefined || poses.times.length === 0) return fail('the simulation recorded no poses');
    const duration = flown ? (poses.times[poses.times.length - 1] ?? requested) : requested;
    const beyond = (params.times ?? []).filter((time) => time > duration + 1e-9);
    if (flown && beyond.length > 0) return fail(`times ${beyond.join(', ')} exceed the flight duration ${duration} s`);

    const wanted = params.times ?? evenTimes(params.frames ?? DEFAULT_FRAMES, duration);
    const framePoses = wanted.map((time) => posesAtTime(poses, time));
    const frameDocs = framePoses.map((bodyPoses) => documentAtPose(doc, bodyPoses));
    const springPoses = framePoses.map((bodyPoses) => springEnds(doc, bodyPoses));
    const springPoints = springPoses.flatMap((ends) => Object.values(ends).flatMap((end) => [end.a, end.b]));
    const paths = traced.map((id) => (poses.bodies[id]?.position ?? []) as Vec3[]);
    const pathBounds = paths.filter((path) => path.length > 0).map((path) => boundsOfPoints(path));
    const sceneBounds = frameDocs.flatMap((frameDoc) => computeSceneSnapshot(frameDoc).bounds ?? []);
    const all: Bounds[] = [...sceneBounds, ...pathBounds, ...(springPoints.length > 0 ? [boundsOfPoints(springPoints)] : [])];
    const frame = all.length === 0 ? null : all.reduce(mergeBounds);

    const width = clamp(Math.round(params.width ?? 420), 64, 2000);
    const height = clamp(Math.round(params.height ?? 320), 64, 2000);
    const view: ViewName = resolved.options.direction ? 'custom' : (params.view ?? 'iso');
    const columns = Math.min(wanted.length, MAX_COLUMNS);
    const rows = Math.ceil(wanted.length / columns);
    const cellHeight = height + LABEL_HEIGHT;
    const layers: string[] = [];
    const frames = wanted.map((time, k) => {
      const frameDoc = frameDocs[k] ?? doc;
      const shading = surfaceShadingOf(frameDoc, ctx);
      const data = renderDocument(frameDoc, view, width, height, {
        ...resolved.options,
        ...(frame === null || resolved.options.light?.shadows === undefined
          ? {}
          : { light: { ...resolved.options.light, shadows: { ...resolved.options.light.shadows, groundBounds: frame } } }),
        frame,
        background: null,
        caption: false,
        ...(shading === undefined ? {} : { shading }),
      });
      const x = (k % columns) * width;
      const y = Math.floor(k / columns) * cellHeight;
      const bodyPoses = framePoses[k] ?? {};
      const project = makeProjector(data.camera, data.orthoHalf, width, height);
      const overlay = paths.flatMap((path, p) => {
        const color = TRACE_COLORS[p % TRACE_COLORS.length] ?? '#ffd24a';
        const screen = path.map((point) => project(point));
        const tracedId = traced[p];
        const here = tracedId === undefined ? undefined : bodyPoses[tracedId]?.position;
        const current = here === undefined ? undefined : project(here);
        const line =
          screen.length < 2
            ? ''
            : `<polyline points="${screen.map((s) => `${r2(s[0])},${r2(s[1])}`).join(' ')}" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.9"/>`;
        const dot =
          current === undefined
            ? ''
            : `<circle cx="${r2(current[0])}" cy="${r2(current[1])}" r="4.5" fill="${color}" stroke="#101020" stroke-width="1.5"/>`;
        return [line, dot];
      });
      const springs = Object.entries(springPoses[k] ?? {});
      const coils = springs.map(([, end]) => {
        const [a, b] = [project(end.a), project(end.b)];
        return springSvg([a[0], a[1]], [b[0], b[1]]);
      });
      layers.push(
        `  <g transform="translate(${x}, ${y + LABEL_HEIGHT})" clip-path="url(#${CELL_CLIP})"><rect width="${width}" height="${height}" fill="none" stroke="#3a3a5a"/>${extractSvgInner(data.svg)}${coils.join('')}${overlay.join('')}</g>`,
        `  <text x="${x + 8}" y="${y + 16}" font-family="monospace" font-size="14" fill="#e8e8f4">${escapeXml(formatTime(time))}</text>`,
      );
      return {
        time: round6(time),
        bodies: Object.fromEntries(
          Object.entries(bodyPoses).map(([id, pose]) => [
            id,
            { position: roundVec(pose.position), rotationDeg: eulerDegOf(pose.orientation) },
          ]),
        ),
        ...(springs.length > 0
          ? {
              springs: Object.fromEntries(
                springs.map(([id, end]) => [
                  id,
                  {
                    a: roundVec(end.a),
                    b: roundVec(end.b),
                    length: round6(Math.hypot(end.a[0] - end.b[0], end.a[1] - end.b[1], end.a[2] - end.b[2])),
                  },
                ]),
              ),
            }
          : {}),
      };
    });
    const legend = traced.map(
      (id, p) =>
        `  <text x="${width * columns - 8}" y="${16 + 16 * p}" text-anchor="end" font-family="monospace" font-size="12" fill="${TRACE_COLORS[p % TRACE_COLORS.length] ?? '#ffd24a'}">trace: ${escapeXml(id)}</text>`,
    );
    const totalWidth = width * columns;
    const totalHeight = cellHeight * rows;
    // each frame is clipped to its own cell: the scene's ground grid extends past the frame and would otherwise draw into the cells below
    const clip = `  <defs><clipPath id="${CELL_CLIP}"><rect width="${width}" height="${height}"/></clipPath></defs>`;
    const svg = svgDocument(totalWidth, totalHeight, [clip, ...layers, ...legend]);
    const times = frames.map((f) => formatTime(f.time).slice(4));
    return report(
      doc,
      `render_motion: ${frames.length} frame(s) of ${Object.keys(frames[0]?.bodies ?? {}).length} body/bodies at ${times.join(', ')} (${view} view, ${sim.samples} samples over ${duration} s)` +
        `${traced.length > 0 ? `; trace of ${traced.join(', ')}` : ''}. CLI: --save m.png writes the PNG, --save m.svg the SVG (both from data.svg).${presentation.summary}`,
      {
        svg,
        width: totalWidth,
        height: totalHeight,
        view,
        duration,
        samples: sim.samples,
        frames,
        ...presentation.data,
        ...(traced.length > 0 ? { trace: Object.fromEntries(traced.map((id, p) => [id, (paths[p] ?? []).map(roundVec)])) } : {}),
      },
    );
  },
});
