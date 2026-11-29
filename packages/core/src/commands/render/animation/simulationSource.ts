/**
 * The `simulation` source of render_animation (FR-MOV-02): ONE simulate_motion run (`detail: 'poses'`, reached through `ctx.registry`), then every
 * frame at its exact instant t_k by pose interpolation (`posesAtTime`) and joint series interpolated linearly at the same instant.
 */

import type { Quaternion, Vec3 } from '../../../model/vectors';
import type { CadDocument } from '../../../model/types';
import { toMetres } from '../../../model/units';
import { documentAtPose, posesAtTime, sampleBracket, type BodyPoseAt } from '../../../geometry/bodyPose';
import type { ExecutionContext } from '../../types';
import { blend, RAD_TO_DEG, XYZ } from './readouts';
import { DRIVE_QUANTITY_NAMES, driveRefOf, resolveDriveRef, type DriveRunSlice, type LedgerSlice } from './driveReadouts';
import { frameTime } from './timeline';
import {
  own,
  refusal,
  type AnimationTimelineEntry,
  type AnimationWarning,
  type MotionFrames,
  type LimitLine,
  type OverlayIds,
  type PlotSeries,
  type ReadoutValue,
  type SourceRefusal,
  type TraceTrack,
} from './types';

/** The recorded-sample cap of simulate_motion (TR-MOV-03). */
const MAX_SAMPLES = 6001;

/** The part of simulate_motion's `data` (detail 'poses') this source reads. */
interface SimulationRun {
  readonly warnings?: readonly string[];
  readonly poses?: { readonly times: number[]; readonly bodies: Record<string, { position: Vec3[]; orientation: Quaternion[] }> };
  readonly series?: { readonly times: number[]; readonly jointPosition: Record<string, number[]> };
  readonly drives?: Record<string, DriveRunSlice>;
  readonly ledger?: LedgerSlice | null;
}

/** A readout or plot quantity on the recorded grid: raw samples, the conversion to its unit (applied after blending) and its limit lines. */
interface QuantitySeries {
  readonly values: readonly number[];
  readonly unit: string;
  readonly convert: (value: number) => number;
  readonly limits: readonly LimitLine[];
}

export interface SimulationSourceInput {
  readonly duration: number;
  readonly timestep?: number | undefined;
  readonly ambientC?: number | undefined;
  readonly playbackRate: number;
  readonly fps: number;
  readonly frames: number;
}

const idsText = (ids: readonly string[]): string => ids.join(', ');

/** Frames of the simulated mechanism, or the reason there are none. */
export function simulationSource(
  doc: CadDocument,
  input: SimulationSourceInput,
  ids: OverlayIds,
  ctx: ExecutionContext | undefined,
): MotionFrames | SourceRefusal {
  const bodies = doc.dynamics?.bodies ?? {};
  const joints = doc.dynamics?.joints ?? {};
  if (Object.keys(bodies).length === 0)
    return refusal('MOV_NO_MOTION', 'the document has no rigid bodies: add_rigid_body and add_body_joint, or use source clips / sweep');
  const unknownTrace = ids.trace.filter((id) => own(bodies, id) === undefined);
  if (unknownTrace.length > 0) return refusal('MOV_UNKNOWN_ID', `trace: no rigid body ${idsText(unknownTrace)}`, unknownTrace);
  const motors = doc.dynamics?.motors ?? {};
  const plotIds = ids.plot ?? [];
  const bodyAxis = (id: string): boolean => {
    const dot = id.lastIndexOf('.');
    return dot > 0 && own(bodies, id.slice(0, dot)) !== undefined && (XYZ as readonly string[]).includes(id.slice(dot + 1));
  };
  const known = (id: string, plot: boolean): boolean =>
    own(joints, id) !== undefined ||
    driveRefOf(id, motors) !== null ||
    (plot ? bodyAxis(id) : own(bodies, id) !== undefined || bodyAxis(id));
  const unknownReadouts = [...ids.readouts.filter((id) => !known(id, false)), ...plotIds.filter((id) => !known(id, true))];
  if (unknownReadouts.length > 0)
    return refusal(
      'MOV_UNKNOWN_ID',
      `readouts / plot: no joint, rigid body or drive quantity ${idsText(unknownReadouts)} (a joint id, a rigid body id or <body>.x|y|z, <motorId>.<${DRIVE_QUANTITY_NAMES.join('|')}>, ledger.<kind>)`,
      unknownReadouts,
    );
  const simulate = ctx?.registry('simulate_motion');
  if (simulate === undefined)
    return refusal('MOV_SOURCE_FAILED', 'simulate_motion is not registered (the dynamics plugin is not installed)');
  const unionIds = [...ids.readouts, ...plotIds];
  const cap = (MAX_SAMPLES - 1) / input.duration;
  const sampleRate = Math.min(input.timestep === undefined ? Infinity : 1 / input.timestep, cap);
  const run = simulate.run(
    doc,
    {
      duration: input.duration,
      detail: 'poses',
      sampleRate,
      ...(unionIds.some((id) => driveRefOf(id, motors) !== null) ? { driveSeries: true } : {}),
      ...(input.ambientC === undefined ? {} : { ambientC: input.ambientC }),
      ...(unionIds.some((id) => id.startsWith('ledger.')) ? { energy: true } : {}),
      ...(input.timestep === undefined ? {} : { timestep: input.timestep }),
    },
    ctx,
  );
  const data = run.data as SimulationRun | undefined;
  if (data === undefined) return refusal('MOV_SOURCE_FAILED', run.summary);
  const { poses, series } = data;
  if (poses === undefined || series === undefined || poses.times.length === 0)
    return refusal('MOV_SOURCE_FAILED', 'the simulation recorded no poses or joint series');
  const metresPerUnit = toMetres(doc, 1);
  const samples = poses.times.length;
  const quantity = (id: string): QuantitySeries | string | null => {
    const joint = own(joints, id);
    if (joint !== undefined) {
      const track = own(series.jointPosition, id);
      if (track === undefined) return `${id}: joint has no position series (a spherical joint has none)`;
      const prismatic = joint.kind === 'prismatic';
      return {
        values: track,
        unit: prismatic ? doc.units : 'deg',
        convert: prismatic ? (v) => v / metresPerUnit : (v) => v * RAD_TO_DEG,
        limits: [],
      };
    }
    const ref = driveRefOf(id, motors);
    if (ref !== null) {
      const resolved = resolveDriveRef(ref, id, data, samples);
      return typeof resolved === 'string' ? resolved : { ...resolved, convert: (v) => v };
    }
    const dot = id.lastIndexOf('.');
    const body = own(poses.bodies, id.slice(0, Math.max(dot, 0)));
    const axis = XYZ.indexOf(id.slice(dot + 1) as (typeof XYZ)[number]);
    if (dot > 0 && body !== undefined && axis >= 0)
      return { values: body.position.map((p) => p[axis] ?? 0), unit: doc.units, convert: (v) => v, limits: [] };
    return null;
  };
  const quantities = new Map<string, QuantitySeries>();
  const missing: string[] = [];
  for (const id of new Set(unionIds)) {
    const found = quantity(id);
    if (typeof found === 'string') missing.push(found);
    else if (found !== null) quantities.set(id, found);
  }
  if (missing.length > 0)
    return refusal(
      'MOV_UNKNOWN_ID',
      `readouts / plot: ${missing.join('; ')}`,
      [...new Set(unionIds)].filter((id) => !quantities.has(id) && own(bodies, id) === undefined),
    );

  const times = Array.from({ length: input.frames }, (_, k) => frameTime(k, input.fps, input.playbackRate));
  const framePoses: Record<string, BodyPoseAt>[] = times.map((t) => posesAtTime(poses, t));
  const timeline = times.map((t, k): AnimationTimelineEntry => {
    const bracket = sampleBracket(poses.times, t);
    const readouts: Record<string, ReadoutValue> = {};
    for (const id of ids.readouts) {
      const found = quantities.get(id);
      if (found !== undefined && bracket !== null) {
        const [a, b] = [found.values[bracket.before] ?? 0, found.values[bracket.after] ?? 0];
        readouts[id] = { value: found.convert(blend(a, b, bracket.weight)), unit: found.unit };
        continue;
      }
      const position = framePoses[k]?.[id]?.position;
      if (position !== undefined) XYZ.forEach((axis, i) => (readouts[`${id}.${axis}`] = { value: position[i] ?? 0, unit: doc.units }));
    }
    return { frame: k, tS: t, ...(bracket === null ? {} : { sample: bracket }), readouts };
  });
  const plot = plotIds.map((id): PlotSeries => {
    const found = quantities.get(id);
    return {
      id,
      unit: found?.unit ?? '',
      times: poses.times,
      values: (found?.values ?? []).map((v) => found?.convert(v) ?? v),
      limits: found?.limits ?? [],
    };
  });
  const traces = ids.trace.map((id): TraceTrack => {
    const track = own(poses.bodies, id);
    if (track === undefined) return { id, path: [], at: [] };
    return { id, path: track.position, at: framePoses.map((pose) => pose[id]?.position ?? track.position[0] ?? [0, 0, 0]) };
  });
  const sampleIntervalS = poses.times.length > 1 ? (poses.times[1] ?? 0) - (poses.times[0] ?? 0) : undefined;
  const warnings: AnimationWarning[] = (data.warnings ?? []).map((message) => ({ code: 'MOV_SIMULATION_WARNING', message }));
  const frameInterval = input.playbackRate / input.fps;
  if (sampleIntervalS !== undefined && sampleIntervalS > frameInterval + 1e-12)
    warnings.push({
      code: 'MOV_SAMPLES_SPARSE',
      message: `the simulation sample interval ${sampleIntervalS} s is longer than a frame interval ${frameInterval} s: poses between samples are interpolated; lower timestep or raise fps / lower playbackRate`,
    });
  return {
    documentAt: (frame) => documentAtPose(doc, framePoses[frame] ?? {}),
    timeline,
    traces,
    warnings,
    ...(plot.length === 0 ? {} : { plot }),
    ...(sampleIntervalS === undefined ? {} : { sampleIntervalS }),
  };
}
