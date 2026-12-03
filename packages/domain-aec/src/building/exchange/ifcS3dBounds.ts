/**
 * Bounding box of the written IFC in the model frame (plant 11 S3D, TECHNICAL_SPEC §5.3 `data.s3d.bboxModelM`): the solids of every product (extruded
 * and revolved profiles, as the corners of their sweep) through the chain of local placements, with the IfcSite placement (the plant offset) left out.
 * Read from the parsed STEP text, so it is what a reader of the file resolves.
 * @invariant pure and linear in the entities; a product without a solid contributes its placement origin; null when nothing is placed
 */

import { stepReferences, type StepEntity, type StepFile, type StepValue } from '@lib/stepRead';
import type { Box3 } from './ifcS3d';
import { add3, cross3, dot3, scale3 } from '@lib/vec3';

type V3 = readonly [number, number, number];
interface Frame {
  readonly o: V3;
  readonly x: V3;
  readonly y: V3;
  readonly z: V3;
}

const IDENTITY: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const unit = (a: V3): V3 => {
  const length = Math.hypot(a[0], a[1], a[2]);
  return length === 0 ? a : scale3(a, 1 / length);
};

const apply = (frame: Frame, p: V3): V3 => add3(frame.o, add3(add3(scale3(frame.x, p[0]), scale3(frame.y, p[1])), scale3(frame.z, p[2])));
/** `outer` applied after `inner`. */
const compose = (outer: Frame, inner: Frame): Frame => ({
  o: apply(outer, inner.o),
  x: apply({ ...outer, o: [0, 0, 0] }, inner.x),
  y: apply({ ...outer, o: [0, 0, 0] }, inner.y),
  z: apply({ ...outer, o: [0, 0, 0] }, inner.z),
});

const ORIGIN: V3 = [0, 0, 0];
const TRIPLE = 3;

/** The first three numbers as a vector, the origin when fewer are given. */
const vec3Of = (values: readonly number[]): V3 =>
  values.length >= TRIPLE ? [values[0] as number, values[1] as number, values[2] as number] : ORIGIN;

/** The first two numbers as a plane point, the plane origin when fewer are given. */
const vec2Of = (values: readonly number[]): readonly [number, number] =>
  values.length >= 2 ? [values[0] as number, values[1] as number] : [0, 0];

const numbers = (value: StepValue | undefined): number[] =>
  Array.isArray(value) ? value.flatMap((item) => (typeof item === 'string' ? [Number(item)] : [])) : [];

class Reader {
  private readonly frames = new Map<number, Frame>();

  constructor(
    private readonly file: StepFile,
    private readonly identity: ReadonlySet<number>,
  ) {}

  entity(ref: StepValue | undefined): StepEntity | undefined {
    return typeof ref === 'string' && ref.startsWith('#') ? this.file.entities.get(Number(ref.slice(1))) : undefined;
  }

  point(ref: StepValue | undefined): V3 {
    return vec3Of(numbers(this.entity(ref)?.args[0]));
  }

  private direction(ref: StepValue | undefined, fallback: V3): V3 {
    const entity = this.entity(ref);
    if (entity === undefined) return fallback;
    return unit(vec3Of(numbers(entity.args[0])));
  }

  /** IfcAxis2Placement3D (location, axis, refDirection) as a frame. */
  axes(ref: StepValue | undefined): Frame {
    const entity = this.entity(ref);
    if (entity === undefined || entity.type !== 'IFCAXIS2PLACEMENT3D') return IDENTITY;
    const z = this.direction(entity.args[1], [0, 0, 1]);
    const reference = this.direction(entity.args[2], [1, 0, 0]);
    const x = unit(add3(reference, scale3(z, -dot3(reference, z))));
    return { o: this.point(entity.args[0]), x, y: cross3(z, x), z };
  }

  placement(ref: StepValue | undefined): Frame {
    const entity = this.entity(ref);
    if (entity === undefined || entity.type !== 'IFCLOCALPLACEMENT' || this.identity.has(entity.id)) return IDENTITY;
    const known = this.frames.get(entity.id);
    if (known !== undefined) return known;
    const own = this.axes(entity.args[1]);
    const frame = entity.args[0] === '$' ? own : compose(this.placement(entity.args[0]), own);
    this.frames.set(entity.id, frame);
    return frame;
  }

  /** The 2D outline points of a profile definition (a box for the parametric shapes). */
  profile(ref: StepValue | undefined): Array<readonly [number, number]> {
    const entity = this.entity(ref);
    if (entity === undefined) return [];
    if (entity.type === 'IFCARBITRARYCLOSEDPROFILEDEF') return this.curve(entity.args[2]);
    if (entity.type === 'IFCMIRROREDPROFILEDEF') return this.profile(entity.args[2]).map(([x, y]) => [-x, y] as const);
    // IfcUShapeProfileDef / IfcCShapeProfileDef / IfcLShapeProfileDef list Depth then FlangeWidth (Length then Width); the others (I, rectangle, hollow) width then depth
    const depthFirst = /^IFC[UCL]SHAPEPROFILEDEF$/.test(entity.type);
    const [width, depth] = depthFirst
      ? ([Number(entity.args[4]), Number(entity.args[3])] as const)
      : ([Number(entity.args[3]), Number(entity.args[4])] as const);
    const half = entity.type.startsWith('IFCCIRCLE') ? ([width, width] as const) : ([width / 2, depth / 2] as const);
    const position = this.entity(entity.args[2]);
    const [cx, cy] = vec2Of(numbers(this.entity(position?.args[0])?.args[0]));
    return [
      [cx - half[0], cy - half[1]],
      [cx + half[0], cy - half[1]],
      [cx + half[0], cy + half[1]],
      [cx - half[0], cy + half[1]],
    ];
  }

  private curve(ref: StepValue | undefined): Array<readonly [number, number]> {
    const entity = this.entity(ref);
    if (entity === undefined) return [];
    if (entity.type === 'IFCPOLYLINE')
      return stepReferences(entity.args).map((id) => {
        return vec2Of(numbers(this.file.entities.get(id)?.args[0]));
      });
    const list = this.entity(entity.args[0]);
    const points = list?.args[0];
    return Array.isArray(points)
      ? points.flatMap((item) => {
          return [vec2Of(numbers(item))];
        })
      : [];
  }

  /** Corner points of a solid in the product frame. */
  solid(entity: StepEntity): V3[] {
    const outline = this.profile(entity.args[0]);
    const position = this.axes(entity.args[1]);
    if (entity.type === 'IFCEXTRUDEDAREASOLID') {
      const direction = this.direction(entity.args[2], [0, 0, 1]);
      const depth = Number(entity.args[3]);
      return outline.flatMap(([x, y]) => [apply(position, [x, y, 0]), apply(position, add3([x, y, 0], scale3(direction, depth)))]);
    }
    if (entity.type !== 'IFCREVOLVEDAREASOLID') return [];
    const axis = this.entity(entity.args[2]);
    const origin = this.point(axis?.args[0]);
    const about = this.direction(axis?.args[1], [0, 0, 1]);
    const angle = Number(entity.args[3]);
    const steps = Math.max(1, Math.ceil(Math.abs(angle) / (Math.PI / 12)));
    return outline.flatMap(([x, y]) =>
      Array.from({ length: steps + 1 }, (_, index) => {
        const theta = (angle * index) / steps;
        const relative = add3([x, y, 0], scale3(origin, -1));
        const rotated = add3(
          add3(scale3(relative, Math.cos(theta)), scale3(cross3(about, relative), Math.sin(theta))),
          scale3(about, dot3(about, relative) * (1 - Math.cos(theta))),
        );
        return apply(position, add3(rotated, origin));
      }),
    );
  }

  /** Solids of a product's representation. */
  solids(product: StepEntity): StepEntity[] {
    const shape = this.entity(product.args[6]);
    if (shape?.type !== 'IFCPRODUCTDEFINITIONSHAPE') return [];
    return stepReferences([shape.args[2] ?? []]).flatMap((id) => {
      const representation = this.file.entities.get(id);
      return stepReferences([representation?.args[3] ?? []]).flatMap((item) => this.file.entities.get(item) ?? []);
    });
  }
}

/** Box (metres) of everything placed; the IfcSite placement is the identity, so the result is in the model frame. */
export function modelBoundsM(file: StepFile): Box3 | null {
  const site = [...file.entities.values()].find((entity) => entity.type === 'IFCSITE');
  const siteRef = site?.args[5];
  const identity = new Set(typeof siteRef === 'string' && siteRef.startsWith('#') ? [Number(siteRef.slice(1))] : []);
  const reader = new Reader(file, identity);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const include = (point: V3): void => {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis] as number, point[axis] as number);
      max[axis] = Math.max(max[axis] as number, point[axis] as number);
    }
  };
  for (const entity of file.entities.values()) {
    const placed = reader.entity(entity.args[5]);
    if (placed?.type !== 'IFCLOCALPLACEMENT' || entity.type === 'IFCSITE' || entity.type === 'IFCBUILDING') continue;
    const frame = reader.placement(entity.args[5]);
    const solids = reader.solids(entity);
    if (solids.length === 0 && reader.entity(entity.args[6]) === undefined) continue;
    const points = solids.flatMap((solid) => reader.solid(solid));
    if (points.length === 0) include(frame.o);
    for (const point of points) include(apply(frame, point));
  }
  return min[0] === Infinity
    ? null
    : { min: min.map((value) => value / 1000) as unknown as V3, max: max.map((value) => value / 1000) as unknown as V3 };
}
