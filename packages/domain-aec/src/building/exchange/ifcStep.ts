import type { Vec2, Vec3 } from '@core/model/types';
import { toCounterClockwise } from '@lib/polygon';
import { quoteStepString } from '@lib/step21/encode';
import { round } from '../../shared/numeric';

/** STEP string literal with IFC escapes (\X2\ for non-ASCII). */
export const ifcString = quoteStepString;

/** STEP REAL: always carries a decimal point. */
export function ifcReal(value: number): string {
  const rounded = round(value, 6);
  if (rounded === 0) return '0.';
  const text = String(rounded);
  if (text.includes('e'))
    return rounded
      .toExponential()
      .replace('e', 'E')
      .replace(/^(-?\d+)E/, '$1.E');
  return text.includes('.') ? text : `${text}.`;
}

export class StepWriter {
  private readonly records: string[] = [];
  private readonly types = new Map<string, number>();

  /** @param rewrite applied to every record before it is stored (the S3D name rule); absent = records are stored as given. */
  constructor(private readonly rewrite?: (entity: string) => string) {}

  add(record: string): string {
    const entity = this.rewrite === undefined ? record : this.rewrite(record);
    this.records.push(entity);
    const type = entity.slice(0, entity.indexOf('('));
    this.types.set(type, (this.types.get(type) ?? 0) + 1);
    return `#${this.records.length}`;
  }

  get count(): number {
    return this.records.length;
  }

  /** Number of records of an entity type (upper case, `IFCPIPESEGMENT`). */
  countOf(type: string): number {
    return this.types.get(type) ?? 0;
  }

  /** The stored records, `#n` being the n-th (1-based); the live list, not a copy. */
  list(): readonly string[] {
    return this.records;
  }

  data(): string {
    return this.records.map((record, index) => `#${index + 1}=${record};`).join('\n');
  }
}

export interface Context {
  readonly writer: StepWriter;
  /** GlobalId for a seed, salted with the building uid. */
  readonly guid: (seed: string) => string;
  readonly mm: (value: number) => number;
  readonly body: string;
  readonly zAxis: string;
  readonly xAxis: string;
}

export function point3(context: Context, x: number, y: number, z: number): string {
  return context.writer.add(`IFCCARTESIANPOINT((${ifcReal(x)},${ifcReal(y)},${ifcReal(z)}))`);
}

/** IfcTriangulatedFaceSet of a closed triangle mesh (positions in mm, 0-based flat indices written 1-based). */
export function triangulatedFaceSet(
  context: Context,
  mesh: { readonly positions: readonly number[]; readonly indices: readonly number[] },
): string {
  const points: string[] = [];
  for (let i = 0; i + 2 < mesh.positions.length; i += 3)
    points.push(
      `(${ifcReal(mesh.positions[i] as number)},${ifcReal(mesh.positions[i + 1] as number)},${ifcReal(mesh.positions[i + 2] as number)})`,
    );
  const faces: string[] = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3)
    faces.push(`(${(mesh.indices[i] as number) + 1},${(mesh.indices[i + 1] as number) + 1},${(mesh.indices[i + 2] as number) + 1})`);
  const list = context.writer.add(`IFCCARTESIANPOINTLIST3D((${points.join(',')}))`);
  return context.writer.add(`IFCTRIANGULATEDFACESET(${list},$,.T.,(${faces.join(',')}),$)`);
}

export function point2(context: Context, [x, y]: Vec2): string {
  return context.writer.add(`IFCCARTESIANPOINT((${ifcReal(x)},${ifcReal(y)}))`);
}

function axis3(context: Context, origin: string, angle = 0): string {
  const reference =
    angle === 0 ? context.xAxis : context.writer.add(`IFCDIRECTION((${ifcReal(Math.cos(angle))},${ifcReal(Math.sin(angle))},0.))`);
  return context.writer.add(`IFCAXIS2PLACEMENT3D(${origin},${context.zAxis},${reference})`);
}

export function placement(context: Context, relativeTo: string, x: number, y: number, z: number, angle = 0): string {
  return context.writer.add(`IFCLOCALPLACEMENT(${relativeTo},${axis3(context, point3(context, x, y, z), angle)})`);
}

/** Placement at plan `location` (document units) and height `zMm` (mm); `angle` turns it about Z. */
export function placementAt(context: Context, relativeTo: string, location: readonly [number, number], zMm: number, angle = 0): string {
  return placement(context, relativeTo, context.mm(location[0]), context.mm(location[1]), zMm, angle);
}

export function extrusion(context: Context, profile: string, depth: number, x = 0, y = 0, z = 0): string {
  return context.writer.add(
    `IFCEXTRUDEDAREASOLID(${profile},${axis3(context, point3(context, x, y, z))},${context.zAxis},${ifcReal(depth)})`,
  );
}

/** Extrusion whose section changes linearly from `profile` to `endProfile` over `depth` (IfcExtrudedAreaSolidTapered). */
export function taperedExtrusion(context: Context, profile: string, endProfile: string, depth: number): string {
  return context.writer.add(
    `IFCEXTRUDEDAREASOLIDTAPERED(${profile},${axis3(context, point3(context, 0, 0, 0))},${context.zAxis},${ifcReal(depth)},${endProfile})`,
  );
}

export function rectangleProfile(context: Context, center: Vec2, xDim: number, yDim: number): string {
  const position = context.writer.add(`IFCAXIS2PLACEMENT2D(${point2(context, center)},$)`);
  return context.writer.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${position},${ifcReal(xDim)},${ifcReal(yDim)})`);
}

export function polygonProfile(context: Context, points: ReadonlyArray<Vec2>): string {
  const refs = toCounterClockwise(points).map((point) => point2(context, point));
  const polyline = context.writer.add(`IFCPOLYLINE((${[...refs, refs[0]].join(',')}))`);
  return context.writer.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${polyline})`);
}

export function shape(
  context: Context,
  items: ReadonlyArray<string>,
  representationType: 'SweptSolid' | 'Tessellation' = 'SweptSolid',
): string {
  const representation = context.writer.add(`IFCSHAPEREPRESENTATION(${context.body},'Body','${representationType}',(${items.join(',')}))`);
  return context.writer.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${representation}))`);
}

/** Property set `name` (IFCPROPERTYSINGLEVALUE records) attached to the product `ref`. */
export function addPropertySet(
  context: Context,
  owner: { readonly id: string; readonly ref: string },
  name: string,
  properties: ReadonlyArray<string>,
): void {
  const { writer } = context;
  const refs = properties.map((property) => writer.add(property));
  const propertySet = writer.add(`IFCPROPERTYSET('${context.guid(`${owner.id}:pset`)}',$,'${name}',$,(${refs.join(',')}))`);
  writer.add(`IFCRELDEFINESBYPROPERTIES('${context.guid(`${owner.id}:rel-pset`)}',$,$,$,(${owner.ref}),${propertySet})`);
}

export function direction(context: Context, [x, y, z]: Vec3): string {
  return context.writer.add(`IFCDIRECTION((${ifcReal(x)},${ifcReal(y)},${ifcReal(z)}))`);
}

/** Local placement at `origin` (mm) with local Z = `axis` and local X = `reference`. */
export function framePlacement(context: Context, relativeTo: string, origin: Vec3, axis: Vec3, reference: Vec3): string {
  const axes = context.writer.add(
    `IFCAXIS2PLACEMENT3D(${point3(context, origin[0], origin[1], origin[2])},${direction(context, axis)},${direction(context, reference)})`,
  );
  return context.writer.add(`IFCLOCALPLACEMENT(${relativeTo},${axes})`);
}

export function circleProfile(context: Context, radius: number): string {
  const position = context.writer.add(`IFCAXIS2PLACEMENT2D(${point2(context, [0, 0])},$)`);
  return context.writer.add(`IFCCIRCLEPROFILEDEF(.AREA.,$,${position},${ifcReal(radius)})`);
}

/** Closed profile of an outline given in document units (converted to mm). */
export function scaledPolygonProfile(context: Context, points: ReadonlyArray<Vec2>): string {
  return polygonProfile(
    context,
    points.map(([x, y]): Vec2 => [context.mm(x), context.mm(y)]),
  );
}
