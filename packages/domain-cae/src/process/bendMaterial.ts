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
  /** Tangent modulus E_t of the opt-in linear isotropic hardening law (MPa), null = elastic-perfectly plastic. */
  readonly tangent: Named | null;
  readonly stressState: StressState;
  readonly unverified: boolean;
  readonly unverifiedReasons: readonly string[];
}

export interface MaterialFailure {
  readonly code: 'PRC_MATERIAL_INPUT_MISSING' | 'PRC_POISSON_MISSING' | 'PRC_UNIT_INVALID' | 'PRC_TANGENT_MODULUS_INVALID';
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

export const tangentModulusSchema = sourcedQuantity(
  'Tangent (hardening) modulus E_t of the linear isotropic hardening law sigma = Y + E_t (eps - Y/E), a stress',
)
  .optional()
  .describe(
    'Opt-in linear isotropic hardening: tangent modulus E_t of the uniaxial stress-strain curve beyond yield, with unit and source, 0 <= E_t < E (0 = elastic-perfectly plastic). There is no default: omit it for the elastic-perfectly plastic model.',
  );

export const recordSchema = z.object({
  recordId: z.string().describe('Material id (create_material name) whose property models hold E and the yield strength.'),
  tangentProperty: z
    .string()
    .optional()
    .describe(
      'Opt-in linear isotropic hardening: name of the record property that holds the tangent modulus E_t (a stress, 0 <= E_t < E), e.g. Et. Omit for the elastic-perfectly plastic model. Not combined with an explicit tangentModulus.',
    ),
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
  readonly tangentModulus?: { readonly value: number; readonly unit: string; readonly source: string } | undefined;
  readonly record?: {
    readonly recordId: string;
    readonly yieldProperty: string;
    readonly tangentProperty?: string | undefined;
    readonly at?: Record<string, { value: number; unit: string }> | undefined;
  };
}

const named = (value: number, unit: string, source: string): Named => ({ value, unit, source, defaulted: false });

function explicitMpa(
  quantity: { readonly value: number; readonly unit: string; readonly source: string },
  path: string,
  allowZero = false,
): Named | MaterialFailure {
  if (quantity.source.trim() === '')
    return { code: 'PRC_MATERIAL_INPUT_MISSING', message: `${path} has no source: say where the value comes from`, path };
  const converted = convertValue(quantity.value, quantity.unit, 'MPa');
  if (isUnitFailure(converted)) return { code: 'PRC_UNIT_INVALID', message: `${path}: ${converted.message}`, path };
  if (!Number.isFinite(converted.value) || (!allowZero && converted.value <= 0))
    return {
      code: 'PRC_MATERIAL_INPUT_MISSING',
      message: `${path} must be a finite positive stress, got ${quantity.value} ${quantity.unit}`,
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

const TANGENT_PATH = 'material.tangentModulus';

/** Relative disagreement above which a record's own j2 linear hardening law is reported against the tangent modulus used. */
const LAW_MISMATCH = 0.01;

/**
 * Tangent modulus (MPa) of the record's j2 linear isotropic law with constant parameters (modulusKind tangent as stored, plastic H converted with E), or null.
 * Only constant `Quantity` parameters are read; a property-model parameter or another law kind gives null (no comparison).
 */
function lawTangentOf(doc: CadDocument, recordId: string, E: number): number | null {
  for (const model of doc.materials[recordId]?.materialModels ?? []) {
    const law = model.model;
    if (law.kind !== 'j2_plasticity' || law.isotropic.kind !== 'linear') continue;
    const modulus = law.isotropic.modulus;
    if (!('unit' in modulus)) continue;
    const converted = convertValue(modulus.value, modulus.unit, 'MPa');
    if (isUnitFailure(converted) || !Number.isFinite(converted.value)) continue;
    if (law.isotropic.modulusKind === 'tangent') return converted.value;
    const plastic = converted.value;
    return (E * plastic) / (E + plastic);
  }
  return null;
}

/** E_t of the opt-in hardening law: explicit or the record property, in MPa with provenance; null when not asked, a failure outside 0 <= E_t < E. */
function tangentOf(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  spec: MaterialSpec,
  E: Named,
): { readonly tangent: Named | null; readonly unverified: boolean; readonly reason: string | null } | MaterialFailure {
  const property = spec.record?.tangentProperty;
  if (spec.tangentModulus !== undefined && property !== undefined)
    return {
      code: 'PRC_TANGENT_MODULUS_INVALID',
      message: 'give tangentModulus OR a record tangentProperty, not both',
      path: TANGENT_PATH,
    };
  let read: Read | MaterialFailure | null = null;
  if (spec.tangentModulus !== undefined) {
    const explicit = explicitMpa(spec.tangentModulus, TANGENT_PATH, true);
    read = isFailure(explicit) ? explicit : { entry: explicit, unverified: false };
  } else if (spec.record !== undefined && property !== undefined) read = recordValue(doc, ctx, spec.record, property, TANGENT_PATH, 'MPa');
  if (read === null) return { tangent: null, unverified: false, reason: null };
  if (isFailure(read)) return read;
  if (read.entry.value < 0 || read.entry.value >= E.value)
    return {
      code: 'PRC_TANGENT_MODULUS_INVALID',
      message: `tangent modulus ${read.entry.value} MPa must satisfy 0 <= E_t < E (${E.value} MPa)`,
      path: TANGENT_PATH,
    };
  const unverifiedReason = read.unverified
    ? `${spec.record?.recordId ?? 'tangentModulus'} ${property ?? 'tangent modulus'} is unverified`
    : null;
  const lawValue = spec.record === undefined ? null : lawTangentOf(doc, spec.record.recordId, E.value);
  const mismatch =
    lawValue !== null && Math.abs(lawValue - read.entry.value) > LAW_MISMATCH * Math.max(lawValue, read.entry.value)
      ? `tangent modulus ${read.entry.value} MPa differs from the j2 linear hardening law of '${spec.record?.recordId ?? ''}' (E_t ${lawValue} MPa): check which one the FE case uses`
      : null;
  return {
    tangent: read.entry,
    unverified: read.unverified || mismatch !== null,
    reason: [unverifiedReason, mismatch].filter((text) => text !== null).join('; ') || null,
  };
}

/**
 * E, yield, the optional tangent modulus and (plane strain) nu in MPa / 1 with their provenance.
 * @invariant explicit values win over a record only when the record is not given; E and yield are both explicit or both read from the record
 * @invariant the tangent modulus is opt-in (no default); explicit tangentModulus or a record tangentProperty, never both
 * @failure a missing / unsourced / non-positive E or yield (or an unsourced / non-finite tangent) -> PRC_MATERIAL_INPUT_MISSING; unconvertible unit -> PRC_UNIT_INVALID; nu missing or out of range for plane strain -> PRC_POISSON_MISSING;
 *   tangent modulus < 0, >= E, or given twice -> PRC_TANGENT_MODULUS_INVALID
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
  const hardening = tangentOf(doc, ctx, spec, E);
  if (isFailure(hardening)) return hardening;
  if (hardening.unverified) {
    unverified = true;
    if (hardening.reason !== null) reasons.push(hardening.reason);
  }
  return { E, Y, nu: nu.nu, tangent: hardening.tangent, stressState: state, unverified, unverifiedReasons: reasons };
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
  tangentModulus: tangentModulusSchema,
  tangentProperty: recordSchema.shape.tangentProperty,
  recordId: recordSchema.shape.recordId.optional(),
  yieldProperty: recordSchema.shape.yieldProperty.optional(),
  at: recordSchema.shape.at,
});

export type SheetMaterialParams = z.infer<typeof sheetMaterialSchema>;

/** Material spec of a `sheetMaterialSchema` value: the explicit E + yield, or the record named by recordId + yieldProperty. */
export function sheetMaterialSpec(material: SheetMaterialParams, nu: MaterialSpec['nu']): MaterialSpec | MaterialFailure {
  if (material.tangentProperty !== undefined && material.recordId === undefined)
    return {
      code: 'PRC_TANGENT_MODULUS_INVALID',
      message: 'tangentProperty reads a property of a material record: give recordId + yieldProperty too, or an explicit tangentModulus',
      path: 'material.tangentProperty',
    };
  if (material.recordId !== undefined) {
    if (material.yieldProperty === undefined)
      return { code: 'PRC_MATERIAL_INPUT_MISSING', message: 'recordId needs yieldProperty (e.g. Fty)', path: 'material.yieldProperty' };
    return {
      nu,
      tangentModulus: material.tangentModulus,
      record: {
        recordId: material.recordId,
        yieldProperty: material.yieldProperty,
        tangentProperty: material.tangentProperty,
        at: material.at,
      },
    };
  }
  return { E: material.E, yield: material.yield, nu, tangentModulus: material.tangentModulus };
}
