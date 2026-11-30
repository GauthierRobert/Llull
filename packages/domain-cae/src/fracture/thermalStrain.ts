/** Thermal strain of a thermo_static analysis for the interaction integral (Shih, Moran & Nakamura 1986): nodal isotropic strain alpha (T - T_ref). */

import type { AnalysisCase, FeArtifactPort, FeMeshArtifact } from '@core/model/analysis';
import { isCteRefusal } from '@core/model/materialCte';
import type { CadDocument } from '@core/model/types';
import { item, type Item } from '../fatigue/items';
import type { Refusal } from './codes';
import { providerFor, secantExpansion } from '../thermomech/cte';
import { resolveTemperatureField } from '../thermomech/field';
import { isOrthotropicCte } from '../thermomech/orthoCte';
import { kelvinOf, temperatureIn } from '../thermomech/units';

const TEMPERATURE_TOLERANCE = 1e-9;

export interface ThermalStrain {
  /** Node id -> isotropic in-plane thermal strain alpha (T - T_ref). */
  readonly strain: ReadonlyMap<number, number>;
  /** Secant CTE about the reference (1/K), constant over the field range. */
  readonly alphaPerK: number;
  readonly referenceK: number;
  readonly minK: number;
  readonly maxK: number;
  readonly items: readonly Item[];
}

/** Presence, not resolution: a material with any cte / thermalStrain model expands. */
const hasCte = (doc: CadDocument, group: string): boolean =>
  (doc.materials[group]?.propertyModels ?? []).some((model) => model.property === 'cte' || model.property === 'thermalStrain');

const refusal = (message: string): Refusal => ({
  code: 'FRC_THERMAL_IN_DOMAIN',
  message: `${message}: the thermal strain term of the domain integral cannot be evaluated, so K is not valid`,
});

/**
 * Nodal thermal strain of the domain material, or null when nothing strains it (no thermo-mechanical set-up, no CTE, uniform field at the reference).
 * @invariant isotropic CTE constant over the field range (secant about the reference); plane stress: eps_th = alpha (T - T_ref) in both in-plane directions; nodal values interpolated by the element shape functions, as the solver does
 * @failure orthotropic CTE, temperature-dependent CTE, a CTE without a usable basis, or a field that cannot be resolved at the mesh nodes -> FRC_THERMAL_IN_DOMAIN
 */
export function thermalStrainOf(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  group: string,
  artifacts: FeArtifactPort | null,
): ThermalStrain | Refusal | null {
  const setup = analysis.thermomech;
  if (setup === undefined || !hasCte(doc, group)) return null;
  const scale = setup.temperatureScale;
  const reference = temperatureIn(setup.referenceTemperature, scale);
  if (reference === null) return refusal('the reference temperature has an invalid unit');
  const material = doc.materials[group];
  if (isOrthotropicCte(material)) return refusal(`material '${group}' has an orthotropic (directional) CTE`);
  const field = resolveTemperatureField(doc, analysis.id, mesh, artifacts);
  if (!field.ok) return refusal(`the temperature field cannot be evaluated (${field.code}: ${field.message})`);
  const tolerance = TEMPERATURE_TOLERANCE * Math.max(1, Math.abs(reference));
  if (Math.abs(field.max - reference) <= tolerance && Math.abs(field.min - reference) <= tolerance) return null;
  const provider = providerFor(doc, setup, group, 'material');
  if (isCteRefusal(provider)) return refusal(`the CTE of '${group}' is unusable (${provider.code}: ${provider.reason})`);
  const [referenceK, minK, maxK] = [kelvinOf(reference, scale), kelvinOf(field.min, scale), kelvinOf(field.max, scale)];
  const table = secantExpansion(doc, group, provider, referenceK, minK, maxK, scale);
  if ('code' in table) return refusal(`the CTE of '${group}' is unusable over the field range (${table.code}: ${table.reason})`);
  const alpha = table.rows[0]?.[0];
  if (table.rows.length !== 1 || alpha === undefined)
    return refusal(`the CTE of '${group}' depends on temperature over the field range ${minK.toFixed(1)}..${maxK.toFixed(1)} K`);
  const strain = new Map<number, number>();
  mesh.nodes.forEach(([id], index) => strain.set(id, alpha * (kelvinOf(field.values[index] ?? reference, scale) - referenceK)));
  const items =
    table.unverifiedReasons.length === 0
      ? []
      : [
          item(
            'FRC_THERMAL_CTE_UNVERIFIED',
            'warning',
            `the CTE of '${group}' is unverified: ${table.unverifiedReasons.join('; ')}`,
            'review the CTE source before relying on K',
            [analysis.id],
          ),
        ];
  return { strain, alphaPerK: alpha, referenceK, minK, maxK, items };
}
