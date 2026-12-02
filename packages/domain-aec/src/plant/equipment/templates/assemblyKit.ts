/**
 * Shared builder of the S3P-M8 envelope assemblies (air cooler, fired heater, compressor, skid, imported shape): layouts are authored in mm in any plan origin
 * with the floor at the lowest z, then centred on the middle of the plan bounding box (frame origin), converted to document units and turned into an
 * `AssemblyTemplate` plus its free-location nozzle records.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { fromMm } from '@core/model/units';
import { isNozzleIssue, nozzleRecord } from '../commands/nozzleParams';
import type { VesselIssue } from '../commands/vesselParams';
import { nozzleProblem } from '../geometry/nozzleChecks';
import type { AssemblyMesh, AssemblyPart, AssemblyTemplate, AssemblyType, NozzleFacing, NozzleKind, NozzleRecord } from '../plantData';

/** A body in mm, any plan origin. */
export interface RawPart {
  readonly envelope?: true;
  readonly axis?: 'x';
  readonly part: string;
  readonly label: string;
  readonly shape: 'box' | 'cylinder' | 'cone' | 'dish' | 'mesh';
  readonly center: Vec3;
  readonly size: Vec3;
  readonly rotationDeg?: Vec3;
  readonly topRadius?: number;
  /** mm, relative to `center`. */
  readonly mesh?: AssemblyMesh;
  /** mm, designer frame. */
  readonly bounds?: { readonly min: Vec3; readonly max: Vec3 };
}

/** A free nozzle in mm: `position` is the flange face centre, `direction` points away from the equipment. */
export interface RawNozzle {
  readonly mark: string;
  readonly service: string;
  readonly dn: number;
  readonly position: Vec3;
  readonly direction: Vec3;
  readonly facing?: NozzleFacing;
  readonly kind?: NozzleKind;
}

export interface AssemblyInput {
  readonly type: AssemblyType;
  readonly parts: readonly RawPart[];
  readonly nozzles: readonly RawNozzle[];
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  readonly rotating: boolean;
  readonly rating: string;
  readonly weightKg?: number | undefined;
  readonly children?: readonly string[] | undefined;
  readonly sourceEntityId?: string | undefined;
  /** Surface of an imported shape in the frame, document units (already relative to the frame origin). */
  readonly mesh?: AssemblyMesh | undefined;
  readonly defaulted: readonly string[];
  /** true: z is kept as authored (0 = the level elevation) instead of moving the lowest part to the floor. */
  readonly keepElevation?: boolean;
}

/** Neck length behind a nozzle flange face, mm (named default of every assembly nozzle). */
export const NECK_MM = 200;

const issue = (code: string, message: string, path: string): VesselIssue => ({ code, message, path });

/** Plan bounding box middle [x, y] and lowest z of `parts`, mm. */
function origin(parts: readonly RawPart[]): Vec3 {
  const low = (axis: 0 | 1 | 2): number => minOf(parts.map((part) => part.bounds?.min[axis] ?? part.center[axis] - part.size[axis] / 2));
  const high = (axis: 0 | 1 | 2): number => maxOf(parts.map((part) => part.bounds?.max[axis] ?? part.center[axis] + part.size[axis] / 2));
  return [(low(0) + high(0)) / 2, (low(1) + high(1)) / 2, low(2)];
}

/** The frame origin the builder moves `parts` to (designer frame, mm): plan middle of the bounds, floor at the lowest z (kept at 0 with `keepElevation`). */
export function assemblyOrigin(parts: readonly RawPart[], keepElevation = false): Vec3 {
  const [ox, oy, lowest] = origin(parts);
  return [ox, oy, keepElevation ? 0 : lowest];
}

/**
 * Template and nozzle records of `input` in document units, frame origin = plan middle, floor z = 0 (a part list that has no z below it keeps its
 * authored heights).
 * @failure no part -> EQP_PARAM_INVALID; unknown rating / DN -> EQP_RATING_UNKNOWN
 */
export function buildAssembly(
  doc: CadDocument,
  input: AssemblyInput,
): { template: AssemblyTemplate; nozzles: NozzleRecord[] } | VesselIssue {
  if (input.parts.length === 0) return issue('EQP_PARAM_INVALID', 'an assembly needs at least one part', 'parts');
  const [ox, oy, oz] = assemblyOrigin(input.parts, input.keepElevation === true);
  const unit = fromMm(doc, 1);
  const shift = (point: Vec3): Vec3 => [(point[0] - ox) * unit, (point[1] - oy) * unit, (point[2] - oz) * unit];
  const parts = input.parts.map(
    (part): AssemblyPart => ({
      ...(part.envelope === true ? { envelope: true as const } : {}),
      ...(part.axis === undefined ? {} : { axis: part.axis }),
      part: part.part,
      label: part.label,
      shape: part.shape,
      center: shift(part.center),
      size: [part.size[0] * unit, part.size[1] * unit, part.size[2] * unit],
      ...(part.rotationDeg === undefined ? {} : { rotationDeg: part.rotationDeg }),
      ...(part.topRadius === undefined ? {} : { topRadius: part.topRadius * unit }),
      ...(part.mesh === undefined
        ? {}
        : { mesh: { positions: part.mesh.positions.map((value) => value * unit), indices: part.mesh.indices } }),
      ...(part.bounds === undefined ? {} : { bounds: { min: shift(part.bounds.min), max: shift(part.bounds.max) } }),
    }),
  );
  const template: AssemblyTemplate = {
    kind: 'assembly',
    type: input.type,
    parts,
    parameters: input.parameters,
    rotating: input.rotating,
    ...(input.weightKg === undefined ? {} : { weightKg: input.weightKg }),
    ...(input.children === undefined ? {} : { children: input.children }),
    ...(input.sourceEntityId === undefined ? {} : { sourceEntityId: input.sourceEntityId }),
    ...(input.mesh === undefined ? {} : { mesh: input.mesh }),
    defaulted: [...input.defaulted],
  };
  const defaulted: string[] = [];
  const nozzles: NozzleRecord[] = [];
  for (const raw of input.nozzles) {
    const record = nozzleRecord(
      doc,
      raw.mark,
      {
        dn: raw.dn,
        rating: input.rating,
        facing: raw.facing ?? 'RF',
        projection: NECK_MM * unit,
        service: raw.service,
        ...(raw.kind === undefined ? {} : { kind: raw.kind }),
        location: { on: 'free', position: shift(raw.position), direction: raw.direction },
      },
      defaulted,
    );
    if (isNozzleIssue(record)) return issue(record.code, `nozzle ${raw.mark}: ${record.message}`, 'rating');
    const problem = nozzleProblem(template, record);
    if (problem !== null) return issue(problem.code, `nozzle ${raw.mark}: ${problem.message}`, problem.path);
    nozzles.push(record);
  }
  return { template, nozzles };
}

/** A box part. */
export const boxPart = (part: string, label: string, center: Vec3, size: Vec3): RawPart => ({ part, label, shape: 'box', center, size });

/** A vertical cylinder part: `base` is the centre of the bottom face. */
export const cylinderPart = (part: string, label: string, base: Vec3, diameter: number, height: number): RawPart => ({
  part,
  label,
  shape: 'cylinder',
  center: [base[0], base[1], base[2] + height / 2],
  size: [diameter, diameter, height],
});

/** A cylinder lying along the equipment X (a barrel casing): `center` is its middle, size [length, D, D]. */
export const horizontalCylinderPart = (part: string, label: string, center: Vec3, length: number, diameter: number): RawPart => ({
  part,
  label,
  shape: 'cylinder',
  axis: 'x',
  center,
  size: [length, diameter, diameter],
});
