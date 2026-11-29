/** Material inputs of the PHY-16 bend commands (TR-PRC-02): explicit `{ value, unit, source }` or an 08 record, resolved to MPa with provenance echoed. */

import { z } from '@core/commands/schema';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { isMissing, materialProperty } from '../environment/materialValue';
import type { StressState } from './springback';

interface Named {
  readonly value: number;
  readonly unit: string;
  readonly source: string;
  readonly defaulted: boolean;
}

export interface BendMaterial {
  readonly E: Named;
  readonly Y: Named;
  readonly nu: Named | null;
  readonly stressState: StressState;
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
}

export interface MaterialFailure {
  readonly code: 'PRC_MATERIAL_INPUT_MISSING' | 'PRC_POISSON_MISSING' | 'PRC_UNIT_INVALID';
  readonly message: string;
  readonly path: string;
}

export const stressStateSchema = z
  .enum(['uniaxial', 'plane_strain'])
  .describe(
    'uniaxial: a narrow strip bent with E and the yield as given. plane_strain: a wide sheet (width much larger than thickness), uses E/(1 - nu^2) and 2Y/sqrt(3) and needs nu.',
  );

export const sourcedQuantity = (what: string): z.ZodObject<{ value: z.ZodNumber; unit: z.ZodString; source: z.ZodString }> =>
  z.object({
    value: z.number().describe(`${what}: the number, in \`unit\`.`),
    unit: z.string().describe("Unit of the value, e.g. 'MPa', 'GPa', 'psi', 'Pa'."),
    source: z.string().describe('Where the value comes from (test report, handbook, supplier, owner data). Mandatory, never blank.'),
  });

export const poissonSchema = z
  .object({
    value: z.number().describe("Poisson's ratio, dimensionless, in (-1, 0.5)."),
    source: z.string().describe('Where the value comes from. Mandatory, never blank.'),
  })
  .describe("Poisson's ratio with its source. Required for stressState plane_strain; ignored (but echoed) for uniaxial.");

export const recordSchema = z.object({
  recordId: z.string().describe('Material id (create_material name) whose property models hold E and the yield strength.'),
  yieldProperty: z
    .string()
    .describe(
      'Name of the yield property to read from the record, e.g. Fty. For forming use the strength of the sheet condition that is bent (annealed / W temper), not the final temper.',
    ),
  at: z
    .record(
      z.string(),
      z.object({ value: z.number().describe('Variable value in `unit`.'), unit: z.string().describe("Unit of the variable, e.g. 'K'.") }),
    )
    .optional()
    .describe(
      "Operating point for variable models, e.g. { T: { value: 293, unit: 'K' } } (the forming temperature). Omit for constant models.",
    ),
});

export interface MaterialSpec {
  readonly E?: { readonly value: number; readonly unit: string; readonly source: string } | undefined;
  readonly yield?: { readonly value: number; readonly unit: string; readonly source: string } | undefined;
  readonly nu?: { readonly value: number; readonly source: string } | undefined;
  readonly record?: {
    readonly recordId: string;
    readonly yieldProperty: string;
    readonly at?: Record<string, { value: number; unit: string }> | undefined;
  };
}

const named = (value: number, unit: string, source: string): Named => ({ value, unit, source, defaulted: false });

function explicitMpa(
  quantity: { readonly value: number; readonly unit: string; readonly source: string },
  path: string,
): Named | MaterialFailure {
  if (quantity.source.trim() === '')
    return { code: 'PRC_MATERIAL_INPUT_MISSING', message: `${path} has no source: say where the value comes from`, path };
  const converted = convertValue(quantity.value, quantity.unit, 'MPa');
  if (isUnitFailure(converted)) return { code: 'PRC_UNIT_INVALID', message: `${path}: ${converted.message}`, path };
  if (!Number.isFinite(converted.value) || converted.value <= 0)
    return {
      code: 'PRC_MATERIAL_INPUT_MISSING',
      message: `${path} must be a positive stress, got ${quantity.value} ${quantity.unit}`,
      path,
    };
  return named(converted.value, 'MPa', quantity.source.trim());
}

const isFailure = (value: unknown): value is MaterialFailure =>
  typeof value === 'object' && value !== null && 'code' in value && 'path' in value;

interface Read {
  readonly entry: Named;
  readonly unverified: boolean;
}

function recordValue(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  record: NonNullable<MaterialSpec['record']>,
  property: string,
  path: string,
  unit: string,
): Read | MaterialFailure {
  const found = materialProperty(doc, ctx, record.recordId, property, unit, record.at ?? {});
  if (isMissing(found))
    return {
      code: 'PRC_MATERIAL_INPUT_MISSING',
      message: `${path}: record '${record.recordId}' ${property} unavailable (${found.code}: ${found.reason})`,
      path,
    };
  return { entry: named(found.value, unit, `${record.recordId} ${property}: ${found.source}`), unverified: found.unverified };
}

function poisson(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  spec: MaterialSpec,
  state: StressState,
): { readonly nu: Named | null; readonly unverified: boolean } | MaterialFailure {
  let nu: Named | null = null;
  let unverified = false;
  if (spec.nu !== undefined) nu = named(spec.nu.value, '1', spec.nu.source.trim());
  else if (spec.record !== undefined) {
    const read = recordValue(doc, ctx, spec.record, 'nu', 'material.nu', '1');
    if (!isFailure(read)) {
      nu = read.entry;
      unverified = read.unverified;
    }
  }
  if (nu === null)
    return state === 'plane_strain'
      ? { code: 'PRC_POISSON_MISSING', message: 'plane_strain needs nu (give nu with a source or a record with a nu model)', path: 'nu' }
      : { nu: null, unverified: false };
  if (nu.source === '') return { code: 'PRC_POISSON_MISSING', message: 'nu has no source: say where the value comes from', path: 'nu' };
  if (!Number.isFinite(nu.value) || nu.value <= -1 || nu.value >= 0.5)
    return { code: 'PRC_POISSON_MISSING', message: `nu ${nu.value} is outside (-1, 0.5)`, path: 'nu' };
  return { nu, unverified };
}

/**
 * E, yield and (plane strain) nu in MPa / 1 with their provenance.
 * @invariant explicit values win over a record only when the record is not given; E and yield are both explicit or both read from the record
 * @failure a missing / unsourced / non-positive E or yield -> PRC_MATERIAL_INPUT_MISSING; unconvertible unit -> PRC_UNIT_INVALID; nu missing or out of range for plane strain -> PRC_POISSON_MISSING
 */
export function resolveMaterial(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  spec: MaterialSpec,
  state: StressState,
): BendMaterial | MaterialFailure {
  const reasons: string[] = [];
  let E: Named | MaterialFailure;
  let Y: Named | MaterialFailure;
  let unverified = false;
  if (spec.record !== undefined && (spec.E !== undefined || spec.yield !== undefined))
    return { code: 'PRC_MATERIAL_INPUT_MISSING', message: 'give E and yield OR a material record, not both', path: 'material' };
  if (spec.E !== undefined && spec.yield !== undefined) {
    E = explicitMpa(spec.E, 'material.E');
    Y = explicitMpa(spec.yield, 'material.yield');
  } else if (spec.record !== undefined) {
    const e = recordValue(doc, ctx, spec.record, 'E', 'material.E', 'MPa');
    if (isFailure(e)) return e;
    const y = recordValue(doc, ctx, spec.record, spec.record.yieldProperty, 'material.yield', 'MPa');
    if (isFailure(y)) return y;
    E = e.entry;
    Y = y.entry;
    if (e.unverified) reasons.push(`${spec.record.recordId} E is unverified`);
    if (y.unverified) reasons.push(`${spec.record.recordId} ${spec.record.yieldProperty} is unverified`);
    unverified = e.unverified || y.unverified;
  } else {
    return {
      code: 'PRC_MATERIAL_INPUT_MISSING',
      message: 'give E and yield (each { value, unit, source }) or a material record { recordId, yieldProperty }',
      path: spec.E === undefined ? 'material.E' : 'material.yield',
    };
  }
  if (isFailure(E)) return E;
  if (isFailure(Y)) return Y;
  const nu = poisson(doc, ctx, spec, state);
  if (isFailure(nu)) return nu;
  if (nu.unverified) {
    unverified = true;
    reasons.push('nu is unverified');
  }
  return { E, Y, nu: nu.nu, stressState: state, unverified, unverifiedReasons: reasons };
}

export const isMaterialFailure = (value: BendMaterial | MaterialFailure): value is MaterialFailure => 'path' in value;

export const sheetMaterialSchema = z.object({
  thickness_mm: z
    .number()
    .optional()
    .describe(
      'Sheet thickness in millimetres. Required with explicit targets; with a sheet part id it defaults to the 07 rule thickness (a different value is refused).',
    ),
  E: sourcedQuantity("Young's modulus")
    .optional()
    .describe('Young modulus with unit and source. Give E and yield together, or recordId + yieldProperty.'),
  yield: sourcedQuantity('Yield strength of the sheet condition that is bent').optional().describe('Yield strength with unit and source.'),
  recordId: recordSchema.shape.recordId.optional(),
  yieldProperty: recordSchema.shape.yieldProperty.optional(),
  at: recordSchema.shape.at,
});

export type SheetMaterialParams = z.infer<typeof sheetMaterialSchema>;

/** Material spec of a `sheetMaterialSchema` value: the explicit E + yield, or the record named by recordId + yieldProperty. */
export function sheetMaterialSpec(material: SheetMaterialParams, nu: MaterialSpec['nu']): MaterialSpec | MaterialFailure {
  if (material.recordId !== undefined) {
    if (material.yieldProperty === undefined)
      return { code: 'PRC_MATERIAL_INPUT_MISSING', message: 'recordId needs yieldProperty (e.g. Fty)', path: 'material.yieldProperty' };
    return { nu, record: { recordId: material.recordId, yieldProperty: material.yieldProperty, at: material.at } };
  }
  return { E: material.E, yield: material.yield, nu };
}
