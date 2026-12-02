/** Input frame of placement commands (S3P-CRD-02, TR-SVC-13): which frame the coordinates of a command are read in, and their conversion to world, once, at the command boundary. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { resolveFrame, type ResolvedFrame } from './frames';
import { own } from '../shared/own';
import { findNamed, getCoordinates, type CoordinateSystem, type CoordinatesSlice } from './model';

/** `frame: "world"` on a command bypasses the active frame. */
export const WORLD_FRAME = 'world';

/** Commands that read their coordinate inputs in the active frame (kept in step with the commands that call `inputFrame`; contract-tested). */
export const ACTIVE_FRAME_COMMANDS: readonly string[] = [
  'coordinates_in_frame',
  'define_space',
  'add_elevation_plane',
  'add_radial_grid',
  'add_vessel',
  'add_process_column',
  'add_heat_exchanger',
  'add_storage_tank',
  'add_pump',
];

export interface InputFrame {
  /** The frame the coordinates are read in; null = world. */
  readonly frame: ResolvedFrame | null;
  /** `explicit`: the command's own `frame` param; `active`: set_active_coordinate_system; `world`: neither. */
  readonly source: 'explicit' | 'active' | 'world';
}

/** The frame a command reads its coordinates in: its `frame` param (id, name, or "world"), else the active frame, else world; `{ error }` when the named frame is unknown. A dangling active frame is world. */
export function inputFrame(doc: CadDocument, reference?: string): InputFrame | { readonly error: string } {
  if (reference === WORLD_FRAME) return { frame: null, source: 'explicit' };
  if (reference !== undefined) {
    const frame = resolveFrame(doc, reference);
    return frame === undefined
      ? { error: `no coordinate frame "${reference}" (list_coordinate_systems lists them)` }
      : { frame, source: 'explicit' };
  }
  const active = getCoordinates(doc).active;
  const frame = active === undefined ? undefined : resolveFrame(doc, active);
  return frame === undefined ? { frame: null, source: 'world' } : { frame, source: 'active' };
}

/** World point of `point` read in the input frame (identity in world); the first coordinate may be a frame label ("Fr50") in a ship frame. A string is the reason there is none. */
export function toWorldPoint(input: InputFrame, point: readonly [number | string, number, number]): Vec3 | string {
  const { frame } = input;
  let first = point[0];
  if (typeof first === 'string') {
    const coordinate = frame?.frameToCoordinate?.(first) ?? null;
    if (coordinate === null) return `"${first}" is not a frame label of ${frame === null ? 'the world frame' : frame.name}`;
    first = coordinate;
  }
  const local: Vec3 = [first, point[1], point[2]];
  if (frame === null) return local;
  return frame.toWorld(local) ?? `[${point.join(', ')}] has no world position in frame ${frame.name} (before the start of the alignment)`;
}

/** Sentence fragment for a summary when the ACTIVE frame was used (the one input the agent did not name); '' otherwise, so commands without an active frame keep their summary. */
export const frameNote = (input: InputFrame): string =>
  input.source === 'active' && input.frame !== null ? ` (coordinates read in the active system ${input.frame.name})` : '';

/** The coordinate system a `system` param names (id or name); without the param, the active frame when it is a coordinate system; "world" forces world. `unknown` = the param names none. */
export function systemInput(
  slice: CoordinatesSlice,
  reference: string | undefined,
): { readonly system?: CoordinateSystem; readonly viaActive: boolean; readonly unknown: boolean } {
  if (reference === WORLD_FRAME) return { viaActive: false, unknown: false };
  if (reference !== undefined) {
    const system = findNamed(slice.systems, slice.systemOrder, reference);
    return system === undefined ? { viaActive: false, unknown: true } : { system, viaActive: false, unknown: false };
  }
  const active = slice.active === undefined ? undefined : own(slice.systems, slice.active);
  return active === undefined ? { viaActive: false, unknown: false } : { system: active, viaActive: true, unknown: false };
}
