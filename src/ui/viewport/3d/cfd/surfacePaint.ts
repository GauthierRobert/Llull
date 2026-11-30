// Turns the decoded flow surface into what the overlay draws: one coloured triangle soup of a per-triangle field (Cp, pressure, speed).
// Pure (typed arrays in and out); the colour scale is the one of the slice and streamlines (`cfdPaint.ts`).

import type { SurfaceFile } from '@aero/index';
import { rampAt, scaleFraction, type ValueRange } from './cfdPaint';

export interface SurfaceField {
  readonly name: string;
  readonly values: Float32Array;
  readonly range: ValueRange | null;
}

/** The field to paint: the asked one when the file carries it, else cp, p, speed in that order; null when none. */
export function surfaceFieldOf(file: SurfaceFile, wanted: string | null): SurfaceField | null {
  const named = (name: string): SurfaceField | undefined => file.fields.find((field) => field.name === name);
  return (wanted === null ? undefined : named(wanted)) ?? named('cp') ?? named('p') ?? named('speed') ?? null;
}

export interface TriangleSoup {
  /** Three points (x y z, scene units) per triangle. */
  readonly positions: Float32Array;
  /** One rgb (0..1) per position; a triangle with no value takes the middle grey. */
  readonly colors: Float32Array;
}

const NO_VALUE: readonly [number, number, number] = [0.5, 0.5, 0.5];

export function surfaceSoup(file: SurfaceFile, field: SurfaceField, range: ValueRange, sceneUnitsPerMetre: number): TriangleSoup {
  const positions = new Float32Array(file.positions.length);
  const colors = new Float32Array(file.positions.length);
  for (let triangle = 0; triangle < file.triangles; triangle += 1) {
    const value = field.values[triangle] ?? Number.NaN;
    const channels = Number.isFinite(value) ? rampAt(scaleFraction(value, range)).map((byte) => byte / 255) : NO_VALUE;
    for (let corner = 0; corner < 3; corner += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const at = 9 * triangle + 3 * corner + axis;
        positions[at] = (file.positions[at] ?? 0) * sceneUnitsPerMetre;
        colors[at] = channels[axis] ?? 0;
      }
    }
  }
  return { positions, colors };
}
