/** `route_pipe` inputs read in a coordinate frame: points and compass legs converted to world once (S3P-CRD-02). */

import type { Vec3 } from '@core/model/vectors';
import type { Compass } from '@aec/systems/shared/linearRoute';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import { routeDirection, routeFrame, routeNote, routePoint, type RouteBasis } from '../../../systems/coordinates/routeFrame';

interface Directed {
  readonly direction: Compass | readonly number[];
}

interface FramedShape {
  readonly from?: object | undefined;
  readonly to?: object | undefined;
  readonly legs?: readonly Directed[] | undefined;
  readonly via?: readonly (readonly number[])[] | undefined;
  readonly inline?:
    | readonly { readonly stemDirection?: readonly number[] | undefined; readonly flatDirection?: readonly number[] | undefined }[]
    | undefined;
}

const vec = (direction: readonly number[]): Vec3 =>
  routeDirection(null, [direction[0] as number, direction[1] as number, direction[2] as number]) as Vec3;

interface BranchStart {
  readonly at: { readonly point: readonly number[] } | { readonly leg: number; readonly distance: number };
}

/** A branch start `{ onRun: { runId, at } }`: an `at.point` is a point and is converted; `{ leg, distance }` is frame independent. */
function branchStart(basis: RouteBasis, end: { onRun: BranchStart }): object | string {
  const { at } = end.onRun;
  if (!('point' in at)) return end;
  const world = routePoint(basis, [at.point[0] as number, at.point[1] as number, at.point[2] as number]);
  return typeof world === 'string' ? world : { ...end, onRun: { ...end.onRun, at: { ...at, point: world } } };
}

/** An open `{ point, direction? }` end converted; ports and `onRun` starts pass through. A string is the refusal reason. */
export function endpoint(basis: RouteBasis, end: object): object | string {
  if ('onRun' in end) return branchStart(basis, end as { onRun: BranchStart });
  if (!('point' in end)) return end;
  const { point, direction, ...rest } = end as { point: readonly number[]; direction?: readonly number[] | undefined };
  const world = routePoint(basis, [point[0] as number, point[1] as number, point[2] as number]);
  if (typeof world === 'string') return world;
  return { ...rest, point: world, ...(direction === undefined ? {} : { direction: routeDirection(basis, vec(direction)) }) };
}

/** The params with start / end / via points and every direction (legs, open-end directions, stem and flat directions) in world axes; a string is the refusal reason. */
export function framePipeParams<P extends FramedShape>(basis: RouteBasis, params: P): P | string {
  const from = params.from === undefined ? undefined : endpoint(basis, params.from);
  if (typeof from === 'string') return from;
  const to = params.to === undefined ? undefined : endpoint(basis, params.to);
  if (typeof to === 'string') return to;
  const via: Vec3[] = [];
  for (const point of params.via ?? []) {
    const world = routePoint(basis, [point[0] as number, point[1] as number, point[2] as number]);
    if (typeof world === 'string') return world;
    via.push(world);
  }
  return {
    ...params,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(params.legs === undefined ? {} : { legs: params.legs.map((leg) => ({ ...leg, direction: routeDirection(basis, leg.direction) })) }),
    ...(params.via === undefined ? {} : { via }),
    ...(params.inline === undefined
      ? {}
      : {
          inline: params.inline.map((item) => ({
            ...item,
            ...(item.stemDirection === undefined ? {} : { stemDirection: routeDirection(basis, vec(item.stemDirection)) }),
            ...(item.flatDirection === undefined ? {} : { flatDirection: routeDirection(basis, vec(item.flatDirection)) }),
          })),
        }),
  };
}

/** The params and basis of a route in the frame it names (or the active one), after the mm check; a refusal result otherwise. */
export function framedPipe<P extends FramedShape>(
  doc: CadDocument,
  given: P & { readonly frame?: string | undefined },
): { readonly basis: RouteBasis | null; readonly params: P } | CommandResult {
  if (doc.units !== 'mm')
    return refuse(
      doc,
      'route_pipe',
      'RTE_UNITS_UNSUPPORTED',
      `plant lengths and catalogue dimensions are mm; this document is in ${doc.units}`,
    );
  const paths = given.frame === undefined ? [] : ['frame'];
  const fail = (reason: string): CommandResult => refuse(doc, 'route_pipe', 'RTE_FRAME_UNSUPPORTED', reason, [], paths);
  const frame = routeFrame(doc, given.frame);
  if ('error' in frame) return fail(frame.error);
  if (frame.basis === null) return { basis: null, params: given };
  const params = framePipeParams(frame.basis, given);
  return typeof params === 'string' ? fail(params) : { basis: frame.basis, params };
}

/** A result with the frame sentence appended to its summary (unchanged without a basis or when refused). */
export function withFrameNote(result: CommandResult, basis: RouteBasis | null): CommandResult {
  return basis === null || result.rejected === true ? result : { ...result, summary: `${result.summary}${routeNote(basis)}` };
}
