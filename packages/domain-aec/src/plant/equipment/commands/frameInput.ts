/** Plan placement of new equipment in a coordinate frame (S3P-CRD-02): the `frame` param or the active frame converts `location` and the plan rotation once, to world. */

import type { CadDocument } from '@core/model/types';
import type { Vec2 } from '@core/model/vectors';
import { z } from '@core/commands/schema';
import type { looseVec2 } from '@core/commands/schema';
import { inputFrame, toWorldPoint } from '../../../systems/coordinates/inputFrame';
import { isRelativePoint, relativePointSchema, resolvePoint } from '../../../systems/coordinates/relativeEntry';

/** `location` param of the equipment commands: `[x, y]` or a point relative to a target ({ relativeTo, offset }, S3P-CRD-06; mm, resolved by `resolveLocation`). */
export const locationInput = (description: string): ReturnType<typeof looseVec2> =>
  z
    .union([z.array(z.number()), relativePointSchema])
    .describe(
      `${description} Or { relativeTo: { object | port | gridPoint }, offset [dx, dy] }: the anchor plus the offset (mm, along the axes of \`frame\`) in that frame.`,
    ) as unknown as ReturnType<typeof looseVec2>;

/** `location` as typed `[x, y]`: a relative point is resolved in the input frame (the one `placeAt` reads); anything else passes through for the caller's own validation. */
export function resolveLocation(
  doc: CadDocument,
  frameRef: string | undefined,
  location: unknown,
): { readonly location: unknown } | { readonly error: string } {
  if (!isRelativePoint(location)) return { location };
  const resolved = resolvePoint(doc, frameRef, location, 2);
  return 'error' in resolved ? resolved : { location: resolved.point };
}

export const frameParam = z
  .string()
  .optional()
  .describe(
    'Coordinate frame `location` and planRotationDeg are given in: a frame id / name (define_coordinate_system, define_ship_frames, define_alignment_frame, "map") or "world". ' +
      'Default: the active frame of set_active_coordinate_system, else world. The plan rotation is read relative to the frame X axis (added to its heading).',
  );

/** What a frame did to the placement, for `data.inputFrame` and the summary. */
export interface FramePlacement {
  readonly frame: string;
  readonly source: 'explicit' | 'active';
  readonly input: Vec2;
  readonly world: Vec2;
  /** Heading of the frame X axis at the point, degrees counter-clockwise from world +X, added to the plan rotation. */
  readonly rotationAddedDeg: number;
}

export interface PlacedAt {
  readonly location: Vec2;
  /** Plan rotation, radians counter-clockwise (element.angle). */
  readonly angle: number;
  readonly placement: FramePlacement | null;
}

/** World location and plan angle of a placement given in `frameRef` (or the active frame); an error string when the frame is unknown or has no position. Without a frame the inputs pass through unchanged. */
export function placeAt(doc: CadDocument, frameRef: string | undefined, location: Vec2, angle: number): PlacedAt | string {
  const input = inputFrame(doc, frameRef);
  if ('error' in input) return input.error;
  const { frame } = input;
  if (frame === null) return { location, angle, placement: null };
  const origin = toWorldPoint(input, [location[0], location[1], 0]);
  const ahead = toWorldPoint(input, [location[0] + 1, location[1], 0]);
  if (typeof origin === 'string') return origin;
  if (typeof ahead === 'string') return ahead;
  const heading = Math.atan2(ahead[1] - origin[1], ahead[0] - origin[0]);
  const world: Vec2 = [origin[0], origin[1]];
  return {
    location: world,
    angle: angle + heading,
    placement: {
      frame: frame.name,
      source: input.source === 'active' ? 'active' : 'explicit',
      input: location,
      world,
      rotationAddedDeg: (heading * 180) / Math.PI,
    },
  };
}

/** Summary fragment: '' without a frame. */
export const placementNote = (placement: FramePlacement | null | undefined): string =>
  placement === null || placement === undefined
    ? ''
    : ` Location [${placement.input.join(', ')}] read in frame ${placement.frame}${placement.source === 'active' ? ' (the active system)' : ''} = world [${placement.world.map((v) => Math.round(v * 1e6) / 1e6).join(', ')}], plan rotation ${Math.round(placement.rotationAddedDeg * 1e6) / 1e6} deg added.`;
