/** Body poses of a flown run (run_flight detail "poses"): the shape simulate_motion's `data.poses` has, so playback and render_motion read both. */

import type { Quaternion, Vec3 } from '@core/model/vectors';
import type { FlightRun } from './flightRun';

export interface FlightPoses {
  readonly times: number[];
  readonly bodies: Record<string, { position: Vec3[]; orientation: Quaternion[] }>;
}

/** Centre-of-mass positions (document units, `metresPerUnit` metres each) and rotations from the start attitude of every recorded body. */
export function flightPoses(run: FlightRun, metresPerUnit: number): FlightPoses {
  const { trace } = run;
  return {
    times: trace.times,
    bodies: Object.fromEntries(
      Object.keys(trace.bodyPosition).map((id) => [
        id,
        {
          position: (trace.bodyPosition[id] ?? []).map((p): Vec3 => [p[0] / metresPerUnit, p[1] / metresPerUnit, p[2] / metresPerUnit]),
          orientation: trace.bodyOrientation[id] ?? [],
        },
      ]),
    ),
  };
}
