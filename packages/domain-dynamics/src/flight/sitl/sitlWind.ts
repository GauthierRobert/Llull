/**
 * Wind of an open-ended SITL session: steady + gusts of the scenario by absolute time, plus the seeded turbulence realised in segments of
 * `horizonS` seconds (the generator's longest run). Segment k uses seed + k (mod 2^53), so a session of any length stays deterministic and
 * never repeats a segment; the field is not continuous across a segment boundary (a new independent realisation starts there).
 */

import type { Vec3 } from '@core/model/vectors';
import { add3 } from '@lib/vec3';
import type { FlightWind } from '../controlModel';
import { windAt, windSource, type WindSource } from '../wind';

const SEED_RANGE = 2 ** 53;

export function sessionWind(wind: FlightWind, horizonS: number): WindSource {
  const { turbulence } = wind;
  const mean: FlightWind = { steady: wind.steady, gusts: wind.gusts };
  if (turbulence === undefined) return (time) => windAt(mean, time);
  let segment = -1;
  let field: WindSource = () => [0, 0, 0];
  return (time): Vec3 => {
    const k = Math.max(0, Math.floor(time / horizonS));
    if (k !== segment) {
      segment = k;
      field = windSource(
        { steady: [0, 0, 0], gusts: [], turbulence: { ...turbulence, seed: (turbulence.seed + k) % SEED_RANGE } },
        horizonS,
      );
    }
    return add3(windAt(mean, time), field(time - k * horizonS));
  };
}
