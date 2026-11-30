/** Cost and embodied-carbon objectives (PHY-12 FR-SEL-14, D-SEL-15): a mass-based index divided by a per-mass price or CO2e, one currency and one boundary per ranking. */

import type { PropertyModel } from '@core/model/propertyModel';
import type { CadDocument } from '@core/model/types';
import { currencyPerMass, isUnitFailure, parseUnit } from '@lib/quantity';
import { unverifiedWarning } from './indices';
import { resolveProperty, type Resolved } from './properties';
import type { Excluded, IndexResult, PropertyUse, ScopedFactor } from './types';

export interface ScopedSpec {
  readonly minimise: 'cost' | 'co2';
  readonly currency?: string | undefined;
  readonly boundary?: string | undefined;
}

type Factor =
  | { readonly ok: true; readonly use: PropertyUse; readonly model: PropertyModel | undefined }
  | { readonly ok: false; readonly code: string; readonly reason: string; readonly property: string };

const PROPERTY = { cost: 'pricePerMass', co2: 'embodiedCarbon' } as const;
const CARBON_UNIT = 'kg/kg';

const currencyOf = (model: PropertyModel): string | null => {
  const parsed = parseUnit(model.unit);
  return isUnitFailure(parsed) ? null : currencyPerMass(parsed);
};

const failure = (resolved: Extract<Resolved, { ok: false }>): Factor => ({
  ok: false,
  code: resolved.code,
  reason: resolved.reason,
  property: resolved.property,
});

/** Price per mass in one currency: the asked one, else the only currency the material has a usable value in (several = SEL_PROPERTY_AMBIGUOUS, never a pick). */
function priceOf(doc: CadDocument, material: string, models: readonly PropertyModel[], wanted: string | undefined): Factor {
  const currencies = [...new Set(models.flatMap((model) => currencyOf(model) ?? []))].filter(
    (code) => wanted === undefined || code === wanted,
  );
  const attempts = currencies.map((code) => resolveProperty(doc, material, 'pricePerMass', `${code}/kg`, {}));
  const usable = attempts.flatMap((attempt) => (attempt.ok ? [attempt] : []));
  const [first] = usable;
  if (first !== undefined && usable.length === 1)
    return { ok: true, use: first.use, model: models.find((model) => model.id === first.use.propertyValueId) };
  if (usable.length > 1)
    return {
      ok: false,
      code: 'SEL_PROPERTY_AMBIGUOUS',
      reason: `pricePerMass is stored in ${usable.map((entry) => entry.use.unit).join(' and ')}: pass objective.currency (no exchange rate is applied)`,
      property: 'pricePerMass',
    };
  const real = attempts.flatMap((attempt) => (attempt.ok || attempt.code === 'MAT_UNIT_DIMENSION' ? [] : [attempt]));
  const [reason] = real;
  if (reason !== undefined) return failure(reason);
  return {
    ok: false,
    code: 'SEL_PROPERTY_MISSING',
    reason: wanted === undefined ? 'no pricePerMass value' : `no pricePerMass value in ${wanted}`,
    property: 'pricePerMass',
  };
}

function factorOf(doc: CadDocument, material: string, spec: ScopedSpec): Factor {
  const property = PROPERTY[spec.minimise];
  const models = (doc.materials[material]?.propertyModels ?? []).filter((model) => model.property === property);
  if (spec.minimise === 'cost') return priceOf(doc, material, models, spec.currency);
  const resolved = resolveProperty(doc, material, property, CARBON_UNIT, { boundary: spec.boundary });
  if (!resolved.ok)
    return failure(
      models.length > 0 && spec.boundary !== undefined && resolved.code === 'SEL_PROPERTY_MISSING'
        ? { ...resolved, reason: `no ${property} value of boundary ${spec.boundary}` }
        : resolved,
    );
  return { ok: true, use: resolved.use, model: models.find((model) => model.id === resolved.use.propertyValueId) };
}

/**
 * The scoped objective of one candidate: `base` (a mass-based index) divided by the price or CO2e per mass; value = index / factor (higher is better), perFunction = factor / index.
 * @failure a missing index input or factor -> Excluded (SEL_PROPERTY_MISSING, every missing name listed); a factor not > 0 -> Excluded
 */
export function applyScoped(doc: CadDocument, material: string, base: IndexResult | Excluded, spec: ScopedSpec): IndexResult | Excluded {
  const factor = factorOf(doc, material, spec);
  if ('code' in base) {
    return factor.ok ? base : { ...base, reason: `${base.reason}; ${factor.reason}`, missing: [...(base.missing ?? []), factor.property] };
  }
  if (!factor.ok) return { material, code: factor.code, reason: factor.reason, missing: [factor.property] };
  const unit = factor.use.unit;
  if (!(factor.use.value > 0))
    return {
      material,
      code: 'SEL_PROPERTY_MISSING',
      reason: `${factor.use.property} = ${factor.use.value} ${unit} is not positive`,
      missing: [factor.use.property],
    };
  const currency = spec.minimise === 'cost' ? unit.split('/')[0] : undefined;
  const boundary = factor.model?.condition?.boundary;
  const scoped: ScopedFactor = {
    minimise: spec.minimise,
    ...(currency !== undefined ? { currency } : {}),
    ...(boundary !== undefined ? { boundary } : {}),
    ...(factor.model?.provenance.accessed !== undefined ? { date: factor.model.provenance.accessed } : {}),
    ...(factor.model?.provenance.licence !== undefined ? { licence: factor.model.provenance.licence } : {}),
    perFunction: factor.use.value / base.value,
    perFunctionUnit: `${unit} / (${base.unit})`,
  };
  const inputs = [...base.inputs, factor.use];
  return {
    ...base,
    value: base.value / factor.use.value,
    unit: `(${base.unit}) per ${unit}`,
    inputs,
    unverified: base.unverified || factor.use.unverified,
    unverifiedReasons: [
      ...new Set([...base.unverifiedReasons, ...factor.use.unverifiedReasons.map((reason) => `${factor.use.property}: ${reason}`)]),
    ],
    warnings: [...base.warnings.filter((warning) => warning.code !== 'SEL_VALUE_UNVERIFIED'), ...unverifiedWarning(material, inputs)],
    scoped,
  };
}

/** A refusal when the candidates of one ranking carry several currencies (cost objectives) or boundaries (CO2 objectives); null otherwise. */
export function mixedScope(
  results: readonly IndexResult[],
): { readonly code: string; readonly message: string; readonly ids: readonly string[] } | null {
  for (const [key, code, label] of [
    ['currency', 'SEL_CURRENCY_MIXED', 'currencies'],
    ['boundary', 'SEL_BOUNDARY_MIXED', 'system boundaries'],
  ] as const) {
    const groups = new Map<string, string[]>();
    for (const result of results) {
      const name = result.scoped?.[key];
      if (name !== undefined) groups.set(name, [...(groups.get(name) ?? []), result.material]);
    }
    if (groups.size > 1) {
      const text = [...groups.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, ids]) => `${name}: ${[...new Set(ids)].sort().join(', ')}`);
      return {
        code,
        message: `one ranking cannot mix ${label} (${text.join('; ')})`,
        ids: [...new Set([...groups.values()].flat())].sort(),
      };
    }
  }
  return null;
}
