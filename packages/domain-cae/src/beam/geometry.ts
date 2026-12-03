/**
 * Beam axis of an analysed part (05 §13.x): a straight prism read from a box (one of its three sides) or a cylinder (its Z axis), in the document
 * frame. The axis, start and length are re-read from the entity at mesh time, so a moved or resized part moves its beam.
 */

import { entityLocalToWorld } from '@core/geometry/entityFrame';
import type { BeamSection, Idealization } from '@core/model/analysis';
import type { Entity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { applyEulerXYZ, inverseEulerXYZ } from '@lib/eulerRotation';
import { MIN_SLENDERNESS, sectionDepth, type BeamRefusal } from './section';
import { add3, dot3, len3, normalize3, ORIGIN, scale3, sub3 } from '@lib/vec3';

/** The geometry of a part as a beam: `end = start + length * axis`. Lengths in document units, world frame. */
export interface BeamPrism {
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly length: number;
  /** Cross-section read from the solid (box: the two other sides, cylinder: its diameter), local 1-axis along `orientation`. */
  readonly section: BeamSection;
  /** Unit world vector the geometry-derived section is measured along (local 1-axis), normal to `axis`. */
  readonly orientation: Vec3;
}

export const isBeamRefusal = (value: BeamPrism | BeamRefusal): value is BeamRefusal => 'code' in value;

/** Two directions closer than this angle (cosine) are the same direction. */
const PARALLEL_COS = Math.cos((1 * Math.PI) / 180);
/** Sides of a box closer than this relative gap tie for "longest". */
const TIE_REL = 1e-9;

const TINY = 1e-12;

/** Rounding noise (below 1e-12) and `-0` written as 0: stored and printed vectors stay free of both. */
const clean = (vector: Vec3): Vec3 => [snapUnit(vector[0]), snapUnit(vector[1]), snapUnit(vector[2])];
const snapUnit = (value: number): number => (Math.abs(value) < 1e-12 ? 0 : value);

/** One side of a box: its local axis index, the world direction of that axis and its size. */
interface Side {
  readonly index: number;
  readonly direction: Vec3;
  readonly size: number;
}

const LOCAL_AXES: readonly Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const worldAxis = (entity: Entity, local: Vec3): Vec3 => normalize3(applyEulerXYZ(local, ORIGIN, entity.rotation));

/** The side of `sides` closest to `direction` within 1 degree (either sense), with the sign that turns it onto `direction`; undefined when none. */
function sideAlong(sides: readonly Side[], direction: Vec3): { readonly side: Side; readonly sign: 1 | -1 } | undefined {
  const unit = normalize3(direction);
  for (const side of sides) {
    const cosine = dot3(side.direction, unit);
    if (Math.abs(cosine) >= PARALLEL_COS) return { side, sign: cosine < 0 ? -1 : 1 };
  }
  return undefined;
}

/** A unit vector normal to `axis`: the world axis least aligned with it, projected on its normal plane (deterministic; for sections that do not care). */
function anyNormal(axis: Vec3): Vec3 {
  const reference = LOCAL_AXES.reduce((best, unit) => (Math.abs(dot3(unit, axis)) < Math.abs(dot3(best, axis)) ? unit : best));
  return clean(normalize3(sub3(reference, scale3(axis, dot3(reference, axis)))));
}

function boxPrism(
  entity: Entity & { readonly kind: 'box' },
  axisHint: Vec3 | undefined,
  orientationHint: Vec3 | undefined,
): BeamPrism | BeamRefusal {
  const sides: readonly Side[] = LOCAL_AXES.map((local, index) => ({
    index,
    direction: worldAxis(entity, local),
    size: entity.size[index as 0 | 1 | 2],
  }));
  const longest = sides.reduce((best, side) => (side.size > best.size ? side : best));
  const hinted = axisHint === undefined ? undefined : sideAlong(sides, axisHint);
  if (axisHint !== undefined && hinted === undefined)
    return { code: 'FEA_BEAM_AXIS_INVALID', message: `beamAxis does not run along a side of box '${entity.id}' (within 1 degree)` };
  if (axisHint === undefined && sides.some((side) => side !== longest && (longest.size - side.size) / longest.size < TIE_REL))
    return {
      code: 'FEA_BEAM_AXIS_AMBIGUOUS',
      message: `box '${entity.id}' has two equal longest sides (${entity.size.join(' x ')}): pass beamAxis, the world direction of the beam axis`,
    };
  const along = hinted === undefined ? { side: longest, sign: 1 as const } : hinted;
  const axis = clean(scale3(along.side.direction, along.sign));
  const cross = sides.filter((side) => side !== along.side);
  const picked = orientationHint === undefined ? undefined : sideAlong(cross, orientationHint);
  if (orientationHint !== undefined && picked === undefined)
    return {
      code: 'FEA_BEAM_ORIENTATION_INVALID',
      message: `beamOrientation does not run along a cross side of box '${entity.id}' (within 1 degree): a section read from the box needs it`,
    };
  // Default 1-axis: the larger cross side (a tie: the lower local axis), so the section reads width >= height.
  const [low, high] = cross;
  const larger = low !== undefined && high !== undefined && high.size > low.size ? high : low;
  const first = picked === undefined ? larger : picked.side;
  const second = cross.find((side) => side !== first);
  if (first === undefined || second === undefined)
    return { code: 'FEA_BEAM_NOT_PRISM', message: `box '${entity.id}' has no cross section` };
  const orientation = clean(scale3(first.direction, picked === undefined ? 1 : picked.sign));
  const start = add3(entityLocalToWorld(entity, [0, 0, 0]), scale3(axis, -along.side.size / 2));
  return { start, axis, length: along.side.size, section: { kind: 'rect', width: first.size, height: second.size }, orientation };
}

function cylinderPrism(
  entity: Entity & { readonly kind: 'cylinder' },
  axisHint: Vec3 | undefined,
  orientationHint: Vec3 | undefined,
): BeamPrism | BeamRefusal {
  const local = worldAxis(entity, [0, 0, 1]);
  const sign = axisHint !== undefined && dot3(normalize3(axisHint), local) < 0 ? -1 : 1;
  if (axisHint !== undefined && Math.abs(dot3(normalize3(axisHint), local)) < PARALLEL_COS)
    return { code: 'FEA_BEAM_AXIS_INVALID', message: `beamAxis does not run along the axis of cylinder '${entity.id}' (within 1 degree)` };
  const axis = clean(scale3(local, sign));
  const orientation = orientationHint === undefined ? anyNormal(axis) : normalToAxis(axis, orientationHint);
  if (orientation === null) return { code: 'FEA_BEAM_ORIENTATION_INVALID', message: 'beamOrientation is parallel to the beam axis' };
  return {
    start: add3(entityLocalToWorld(entity, [0, 0, 0]), scale3(axis, -entity.height / 2)),
    axis,
    length: entity.height,
    section: { kind: 'circ', diameter: 2 * entity.radius },
    orientation,
  };
}

/**
 * Beam prism of `entity`: a box (axis = its longest side, or the side `axisHint` names) or a cylinder.
 * @failure other kinds -> FEA_BEAM_NOT_PRISM; two equal longest sides without a hint -> FEA_BEAM_AXIS_AMBIGUOUS; a hint along no side / axis ->
 *   FEA_BEAM_AXIS_INVALID / FEA_BEAM_ORIENTATION_INVALID; zero size -> FEA_BEAM_NOT_PRISM
 */
export function beamPrismOf(entity: Entity, axisHint?: Vec3, orientationHint?: Vec3): BeamPrism | BeamRefusal {
  if (axisHint !== undefined && len3(axisHint) < TINY)
    return { code: 'FEA_BEAM_AXIS_INVALID', message: 'beamAxis must be a non-zero direction' };
  if (orientationHint !== undefined && len3(orientationHint) < TINY)
    return { code: 'FEA_BEAM_ORIENTATION_INVALID', message: 'beamOrientation must be a non-zero direction' };
  if (entity.kind === 'box' && entity.size.every((side) => side > 0)) return boxPrism(entity, axisHint, orientationHint);
  if (entity.kind === 'cylinder' && entity.radius > 0 && entity.height > 0) return cylinderPrism(entity, axisHint, orientationHint);
  return {
    code: 'FEA_BEAM_NOT_PRISM',
    message: `'${entity.id}' (${entity.kind}) is not a straight prism the beam idealization reads: only boxes (axis along a side) and cylinders are built`,
  };
}

/** Unit world vector `orientation` made exactly normal to `axis` (Gram-Schmidt), or null when it is parallel to it. */
export function normalToAxis(axis: Vec3, orientation: Vec3): Vec3 | null {
  const normal = sub3(orientation, scale3(axis, dot3(orientation, axis)));
  return len3(normal) < 1e-9 * Math.max(1, len3(orientation)) ? null : clean(normalize3(normal));
}

/** A beam part as `set_part_idealization` stored it. */
type BeamPart = Extract<Idealization, { readonly kind: 'beam' }>;

/** The stored axis may differ from the current one by at most this angle (cosine of 89 degrees: normal within 1 degree) for an explicit orientation. */
const NORMAL_SIN = Math.sin((1 * Math.PI) / 180);

/** Axis, start, length, section and 1-axis of a beam part as the part's entity is NOW (see `beamFrameOf`). */
export interface BeamFrame {
  readonly start: Vec3;
  readonly axis: Vec3;
  readonly length: number;
  readonly section: BeamSection;
  readonly orientation: Vec3;
}

/**
 * The frame of `part` on `entity` as it is now. `sectionFrom: 'geometry'`: axis, length, section and 1-axis are re-read from the entity (the stored axis and
 * 1-axis pick the side), so a resized or turned part follows; `'given'`: the stored section is kept and its 1-axis (stored in the part's LOCAL frame, so it turns
 * with the part) must still be normal to the axis.
 * @failure the entity no longer fits the stored axis / orientation -> FEA_BEAM_AXIS_INVALID / FEA_BEAM_ORIENTATION_INVALID / FEA_BEAM_NOT_PRISM (named, "set it again")
 */
export function beamFrameOf(entity: Entity, part: BeamPart): BeamFrame | BeamRefusal {
  const again = (refusal: BeamRefusal): BeamRefusal => ({
    code: refusal.code,
    message: `${refusal.message} (the part changed since set_part_idealization: set it again)`,
  });
  const fromGeometry = part.sectionFrom === 'geometry';
  const prism = beamPrismOf(entity, part.axis, fromGeometry ? part.orientation : undefined);
  if (isBeamRefusal(prism)) return again(prism);
  const depth = sectionDepth(fromGeometry ? prism.section : part.section);
  if (!(prism.length >= MIN_SLENDERNESS * depth))
    return again({
      code: 'FEA_BEAM_NOT_SLENDER',
      message: `'${entity.id}': length ${prism.length} along the stored axis is under ${MIN_SLENDERNESS} section depths (${depth})`,
    });
  if (fromGeometry) return prism;
  // a given section keeps its 1-axis in the part's local frame: it turns with the part
  const stored = applyEulerXYZ(part.orientation, ORIGIN, entity.rotation);
  const orientation = Math.abs(dot3(prism.axis, stored)) > NORMAL_SIN ? null : normalToAxis(prism.axis, stored);
  if (orientation === null)
    return again({
      code: 'FEA_BEAM_ORIENTATION_INVALID',
      message: `the section 1-axis of '${entity.id}' is no longer normal to its beam axis`,
    });
  return { start: prism.start, axis: prism.axis, length: prism.length, section: part.section, orientation };
}

/** World vector `world` expressed in the local frame of `entity` (how a given section stores its 1-axis). */
export const toLocalFrame = (entity: Entity, world: Vec3): Vec3 => clean(inverseEulerXYZ(world, entity.rotation));
