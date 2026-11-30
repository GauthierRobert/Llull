/** Body poses of a recorded run (`data.poses` of simulate_motion detail "poses" and run_flight detail "poses"): centre of mass in document units + rotation from the start. */

import type { SimulationTrace } from '@core/dynamics/physicsEngine';
import type { Quaternion, Vec3 } from '@core/model/vectors';

export interface TracePoses {
  readonly times: number[];
  readonly bodies: Record<string, { position: Vec3[]; orientation: Quaternion[] }>;
}

export function posesOfTrace(trace: SimulationTrace, metresPerUnit: number): TracePoses {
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
