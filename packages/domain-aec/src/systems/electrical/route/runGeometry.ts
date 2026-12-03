/**
 * Geometry of a containment run (TR-ELC-01): the polyline of its legs, a bend at every turn with the radius the spec gives for the turn plane
 * (horizontal / vertical), tangent points and arc points, and the straight segment between the bends. Pure; document units are mm.
 * @invariant a turn needs the spec's `bend` fitting and a radius for its plane (ELC_NO_FITTING); a leg shorter than its two tangents is refused (ELC_ROUTE_INVALID)
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, dot3, len3, scale3, sub3 } from '@lib/vec3';
import { turnsOf, unitVector, walkLegs, type TurnPlane } from '../../shared/linearRoute';
import type { ContainmentRun, ContainmentSpec } from '../model';
import { ductBankConfig, ductBankSection } from './ductBank';
import { legSections, sameSection, type LegSection } from './legSections';

/** Display step of a bend arc, degrees (a rendering proportion, not a limit). */
const ARC_STEP_DEG = 15;

export interface RunBend {
  /** Index of the corner point in `points`. */
  readonly index: number;
  readonly point: Vec3;
  readonly angleDeg: number;
  readonly plane: TurnPlane;
  readonly radiusMm: number;
  readonly tangentMm: number;
  /** Arc from the incoming tangent point to the outgoing one (at least two points). */
  readonly arc: readonly Vec3[];
}

export interface RunSegment {
  readonly leg: number;
  /** Corner to corner (what a cable measures along). */
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMm: number;
  /** The straight body between the bend tangents. */
  readonly bodyFrom: Vec3;
  readonly bodyTo: Vec3;
}

/** A width / size change at the start of leg `index`: the reducer body lies on that leg, from the bend tangent (if any) over the spec's reducer length. */
export interface RunReducer {
  readonly index: number;
  readonly point: Vec3;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMm: number;
  readonly before: LegSection;
  readonly after: LegSection;
}

export interface RunGeometry {
  readonly ok: true;
  readonly points: readonly Vec3[];
  readonly segments: readonly RunSegment[];
  readonly bends: readonly RunBend[];
  readonly reducers: readonly RunReducer[];
}

export interface RunGeometryFailure {
  readonly ok: false;
  readonly code: 'ELC_NO_FITTING' | 'ELC_ROUTE_INVALID';
  readonly reason: string;
}

/** The bend radius the spec gives a run for a turn in `plane`, or why it has none. */
export function bendRadiusFor(spec: ContainmentSpec, run: Pick<ContainmentRun, 'type' | 'size'>, plane: TurnPlane): number | string {
  if (!spec.fittings.includes('bend')) return `spec ${spec.id} has no bend fitting`;
  const conduitSize = run.type === 'duct_bank' ? ductBankConfig(spec, run.size)?.conduitSize : run.size;
  const conduit =
    run.type === 'conduit' || run.type === 'duct_bank'
      ? spec.conduitSizes.find((size) => size.size === conduitSize)?.bendRadiusMm
      : undefined;
  const radius = conduit ?? (plane === 'horizontal' ? spec.horizontalBendRadiusMm : spec.verticalBendRadiusMm);
  return radius ?? `spec ${spec.id} gives no ${plane === 'horizontal' ? 'horizontal' : 'vertical'} bend radius`;
}

function arcPoints(corner: Vec3, before: Vec3, after: Vec3, angleDeg: number, radius: number, tangent: number): Vec3[] {
  const entry = sub3(corner, scale3(before, tangent));
  const inward = unitVector(sub3(after, scale3(before, dot3(after, before))));
  const centre = add3(entry, scale3(inward, radius));
  const steps = Math.max(2, Math.ceil(angleDeg / ARC_STEP_DEG));
  const points: Vec3[] = [];
  for (let k = 0; k <= steps; k++) {
    const phi = ((angleDeg * k) / steps) * (Math.PI / 180);
    points.push(add3(centre, add3(scale3(inward, -radius * Math.cos(phi)), scale3(before, radius * Math.sin(phi)))));
  }
  return points;
}

/** Why the type or a leg section of `run` is not one `spec` has (a spec replaced after the run was routed), or null. */
function specProblem(run: ContainmentRun, spec: ContainmentSpec): string | null {
  if (run.type === 'reservation')
    return run.widthMm === undefined || run.heightMm === undefined ? `reservation ${run.id} has no widthMm / heightMm` : null;
  if (!spec.types.includes(run.type)) return `spec ${spec.id} no longer has type ${run.type}`;
  if (run.type === 'duct_bank')
    return ductBankSection(spec, run.size) === null ? `duct bank ${run.size ?? 'none'} is not a configuration of spec ${spec.id}` : null;
  for (const [leg, section] of legSections(run).entries()) {
    if (
      run.type === 'conduit'
        ? !spec.conduitSizes.some((size) => size.size === section.size)
        : section.widthMm === undefined || !spec.widthsMm.includes(section.widthMm)
    )
      return `leg ${leg}: ${run.type === 'conduit' ? `conduit size ${section.size ?? 'none'}` : `width ${section.widthMm ?? 'none'} mm`} is not in spec ${spec.id}`;
    if (run.type !== 'conduit' && (spec.heightMm ?? spec.loadingDepthMm) === undefined)
      return `spec ${spec.id} gives no section height (heightMm or loadingDepthMm)`;
  }
  return null;
}

/** The geometry of `run` under `spec`, or the refusal code and reason. */
export function runGeometry(run: ContainmentRun, spec: ContainmentSpec): RunGeometry | RunGeometryFailure {
  let bySpec = MEMO.get(spec);
  if (bySpec === undefined) MEMO.set(spec, (bySpec = new WeakMap()));
  let known = bySpec.get(run);
  if (known === undefined) bySpec.set(run, (known = freezeDeep(computeGeometry(run, spec))));
  return known;
}

/** Freezes `value` and everything it holds (the memoised geometry is shared by every caller, so an in-place edit must throw, not leak into the next command). */
function freezeDeep<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) freezeDeep(inner);
  }
  return value;
}

/** Documents are immutable: the geometry of a (spec, run) record pair is computed once however many commands rebuild the graph. */
const MEMO = new WeakMap<ContainmentSpec, WeakMap<ContainmentRun, RunGeometry | RunGeometryFailure>>();

function computeGeometry(run: ContainmentRun, spec: ContainmentSpec): RunGeometry | RunGeometryFailure {
  const problem = specProblem(run, spec);
  if (problem !== null) return { ok: false, code: 'ELC_ROUTE_INVALID', reason: problem };
  const walked = walkLegs(run.start, run.legs);
  if (!walked.ok) return { ok: false, code: 'ELC_ROUTE_INVALID', reason: walked.reason };
  const { points } = walked;
  const bends: RunBend[] = [];
  for (const turn of turnsOf(points)) {
    if (turn.angleDeg > 179)
      return {
        ok: false,
        code: 'ELC_ROUTE_INVALID',
        reason: `the run reverses at point ${turn.index}: a bend cannot turn by ${+turn.angleDeg.toFixed(2)} degrees`,
      };
    const radius = bendRadiusFor(spec, run, turn.plane);
    if (typeof radius === 'string')
      return {
        ok: false,
        code: 'ELC_NO_FITTING',
        reason: `${radius} (turn ${turn.index}, ${turn.plane}, ${+turn.angleDeg.toFixed(2)} degrees)`,
      };
    const tangent = radius * Math.tan((turn.angleDeg * Math.PI) / 360);
    bends.push({
      index: turn.index,
      point: turn.point,
      angleDeg: turn.angleDeg,
      plane: turn.plane,
      radiusMm: radius,
      tangentMm: tangent,
      arc: arcPoints(turn.point, turn.before, turn.after, turn.angleDeg, radius, tangent),
    });
  }
  const tangentAt = (index: number): number => {
    const bend = bends.find((candidate) => candidate.index === index);
    return bend === undefined ? 0 : bend.tangentMm;
  };
  const sections = legSections(run);
  const segments: RunSegment[] = [];
  const reducers: RunReducer[] = [];
  for (let leg = 0; leg + 1 < points.length; leg++) {
    const [from, to] = [points[leg] as Vec3, points[leg + 1] as Vec3];
    const lengthMm = len3(sub3(to, from));
    const [cutStart, cutEnd] = [tangentAt(leg), tangentAt(leg + 1)];
    const changes = leg > 0 && !sameSection(sections[leg - 1], sections[leg]);
    if (changes && !spec.fittings.includes('reducer'))
      return { ok: false, code: 'ELC_NO_FITTING', reason: `spec ${spec.id} has no reducer fitting (width / size change at leg ${leg})` };
    if (changes && spec.reducerLengthMm === undefined)
      return { ok: false, code: 'ELC_NO_FITTING', reason: `spec ${spec.id} gives no reducerLengthMm (width / size change at leg ${leg})` };
    const reducerMm = changes ? (spec.reducerLengthMm as number) : 0;
    if (cutStart + reducerMm + cutEnd > lengthMm + 1e-9)
      return {
        ok: false,
        code: 'ELC_ROUTE_INVALID',
        reason: `leg ${leg} is ${+lengthMm.toFixed(3)} mm: shorter than its bend tangents and reducer (${+cutStart.toFixed(3)} + ${+reducerMm.toFixed(3)} + ${+cutEnd.toFixed(3)} mm)`,
      };
    const u = unitVector(sub3(to, from));
    const reducerFrom = add3(from, scale3(u, cutStart));
    const reducerTo = add3(from, scale3(u, cutStart + reducerMm));
    if (changes)
      reducers.push({
        index: leg,
        point: from,
        from: reducerFrom,
        to: reducerTo,
        lengthMm: reducerMm,
        before: sections[leg - 1] as LegSection,
        after: sections[leg] as LegSection,
      });
    segments.push({ leg, from, to, lengthMm, bodyFrom: reducerTo, bodyTo: sub3(to, scale3(u, cutEnd)) });
  }
  return { ok: true, points, segments, bends, reducers };
}
