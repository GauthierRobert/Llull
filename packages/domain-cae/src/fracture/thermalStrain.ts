/** Thermal strain of a thermo_static analysis for the interaction integral (Shih, Moran & Nakamura 1986): nodal temperatures + secant CTE per material axis. */

import type { AnalysisCase, FeArtifactPort, FeMeshArtifact } from '@core/model/analysis';
import { isCteRefusal } from '@core/model/materialCte';
import type { CadDocument } from '@core/model/types';
import { elasticTable } from '../decks/elastic';
import { item, type Item } from '../fatigue/items';
import type { Refusal } from './codes';
import { providerFor, secantExpansion } from '../thermomech/cte';
import { resolveTemperatureField } from '../thermomech/field';
import { isOrthotropicCte, orthotropicExpansion } from '../thermomech/orthoCte';
import { kelvinOf, temperatureIn } from '../thermomech/units';
import type { PlaneState } from './planeElements';
import type { AlphaSeries, PlaneThermal } from './thermalExpansion';

const TEMPERATURE_TOLERANCE = 1e-9;
/** Tolerance on the unit axes of a material orientation (out-of-plane component, agreement between parts). */
const AXIS_TOLERANCE = 1e-9;

export interface ThermalStrain {
  readonly thermal: PlaneThermal;
  /** Secant CTE (1/K) along material axis 1 / 2 at the temperature of the field farthest from the reference. */
  readonly alphaPerK: number;
  readonly alpha2PerK: number;
  readonly orthotropic: boolean;
  readonly temperatureDependent: boolean;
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

/** True when an elastic property model (E, nu, G) names a material direction: the stiffness is orthotropic. */
const hasDirectionalStiffness = (doc: CadDocument, group: string): boolean =>
  (doc.materials[group]?.propertyModels ?? []).some((model) => ['E', 'nu', 'G'].includes(model.property) && model.direction !== undefined);

/** Angle (rad) of material axis 1 of the mesh parts of `group`, or a reason: document X axis unless `set_material_orientation` gives the axes. */
function axisAngleOf(doc: CadDocument, analysis: AnalysisCase, mesh: FeMeshArtifact, group: string): number | string {
  const setup = analysis.thermomech;
  const parts = [...new Set(mesh.blocks.map((block) => block.entityId))].filter(
    (id) => Object.hasOwn(doc.entities, id) && doc.entities[id]?.materialId === group,
  );
  const angles: number[] = [];
  for (const id of parts) {
    const given = Object.hasOwn(setup?.orientations ?? {}, id) ? setup?.orientations?.[id] : undefined;
    if (given === undefined) {
      if ((doc.entities[id]?.rotation ?? []).some((angle) => angle !== 0))
        return `part '${id}' is rotated and has an orthotropic CTE (TMC_ORIENTATION_REQUIRED): give its material directions with set_material_orientation`;
      angles.push(0);
      continue;
    }
    if (Math.abs(given.axis1[2]) > AXIS_TOLERANCE || Math.abs(given.axis2[2]) > AXIS_TOLERANCE)
      return `the material directions of part '${id}' leave the model plane (axis z components must be 0)`;
    angles.push(Math.atan2(given.axis1[1], given.axis1[0]));
  }
  const [first] = angles;
  if (first === undefined) return 0;
  const apart = (angle: number): number => Math.abs(Math.sin(angle - first));
  if (angles.some((angle) => apart(angle) > AXIS_TOLERANCE))
    return `the parts of material '${group}' have different material directions: one domain material needs one orientation`;
  return first;
}

interface SeriesFound {
  readonly axes: readonly [AlphaSeries, AlphaSeries];
  /** Secant CTE along the out-of-plane material axis 3 (the series of the isotropic CTE, direction 3 of an orthotropic one). */
  readonly axis3: AlphaSeries;
  readonly angle: number;
  readonly unverified: readonly string[];
  readonly orthotropic: boolean;
}

/** CTE series of the domain material along material axes 1 and 2 (the same one for an isotropic CTE), or a refusal. */
function seriesOf(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  group: string,
  limits: { readonly referenceK: number; readonly minK: number; readonly maxK: number },
): SeriesFound | Refusal {
  const setup = analysis.thermomech;
  if (setup === undefined) return refusal('the analysis has no thermo-mechanical set-up');
  const scale = setup.temperatureScale;
  const toSeries = (rows: readonly (readonly number[])[], index: number): AlphaSeries => ({
    kelvin: rows.length === 1 ? [] : rows.map((row) => kelvinOf(row[3] ?? Number.NaN, scale)),
    alpha: rows.map((row) => row[index] ?? Number.NaN),
  });
  if (hasDirectionalStiffness(doc, group))
    return refusal(
      `material '${group}' has an orthotropic stiffness (directional E / nu / G): the Williams auxiliary fields are isotropic`,
    );
  const checked = (found: SeriesFound): SeriesFound | Refusal => {
    const bad =
      found.axes.some(
        (series) =>
          series.alpha.some((value) => !Number.isFinite(value)) ||
          series.kelvin.some((value, i) => !Number.isFinite(value) || (i > 0 && value <= (series.kelvin[i - 1] ?? Number.NaN))),
      ) || found.axis3.alpha.some((value) => !Number.isFinite(value));
    return bad ? refusal(`the CTE table of '${group}' is not finite and ascending in temperature`) : found;
  };
  if (isOrthotropicCte(doc.materials[group])) {
    const angle = axisAngleOf(doc, analysis, mesh, group);
    if (typeof angle === 'string') return refusal(angle);
    const table = orthotropicExpansion(doc, setup, group, limits.minK, limits.maxK);
    if ('code' in table) return refusal(`the orthotropic CTE of '${group}' is unusable (${table.code}: ${table.reason})`);
    return checked({
      axes: [toSeries(table.rows, 0), toSeries(table.rows, 1)],
      axis3: toSeries(table.rows, 2),
      angle,
      unverified: table.unverifiedReasons,
      orthotropic: true,
    });
  }
  const provider = providerFor(doc, setup, group, 'material');
  if (isCteRefusal(provider)) return refusal(`the CTE of '${group}' is unusable (${provider.code}: ${provider.reason})`);
  const table = secantExpansion(doc, group, provider, limits.referenceK, limits.minK, limits.maxK, scale);
  if ('code' in table) return refusal(`the CTE of '${group}' is unusable over the field range (${table.code}: ${table.reason})`);
  const series: AlphaSeries = {
    kelvin: table.rows.length === 1 ? [] : table.rows.map((row) => kelvinOf(row[1] ?? Number.NaN, scale)),
    alpha: table.rows.map((row) => row[0]),
  };
  return checked({ axes: [series, series], axis3: series, angle: 0, unverified: table.unverifiedReasons, orthotropic: false });
}

/**
 * Temperatures at the mesh nodes and the secant CTE of the domain material, or null when nothing strains it (no thermo-mechanical set-up, no CTE, uniform field at the reference).
 * @invariant isotropic stiffness: eps_th = alpha_s,i (T) (T - T_ref) along material axes i = 1, 2 (secant tables exactly as written to the solver deck, linear between rows, evaluated at the Gauss point temperature); isotropic CTE = both axes equal; axis 1 is the document X axis unless the part has a material orientation; plane strain (`plane.state`): the thermal field also carries the out-of-plane CTE (isotropic: the same; orthotropic: direction 3) and nu, so the in-plane eigenstrain is eps_th + nu alpha_3 (T - T_ref) I; nodal temperatures interpolated by the element shape functions, as the solver does
 * @invariant the orientation check covers every mesh part of the material, not only those inside the rings; E / nu must be constant over the field range (the domain identity needs C constant)
 * @failure E / nu depending on temperature over the field range, a directional E / nu / G model (orthotropic stiffness), a CTE without a usable basis or outside its validity or with a non-finite / non-ascending table, an incomplete or out-of-plane orthotropic CTE, a rotated part with an orthotropic CTE and no set_material_orientation (TMC_ORIENTATION_REQUIRED), mesh parts of one material with different orientations, or a field that cannot be resolved at the mesh nodes -> FRC_THERMAL_IN_DOMAIN
 */
export function thermalStrainOf(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  group: string,
  artifacts: FeArtifactPort | null,
  plane: { readonly state: PlaneState; readonly nu: number } = { state: 'plane_stress', nu: 0 },
): ThermalStrain | Refusal | null {
  const setup = analysis.thermomech;
  if (setup === undefined || !hasCte(doc, group)) return null;
  const scale = setup.temperatureScale;
  const reference = temperatureIn(setup.referenceTemperature, scale);
  if (reference === null) return refusal('the reference temperature has an invalid unit');
  const field = resolveTemperatureField(doc, analysis.id, mesh, artifacts);
  if (!field.ok) return refusal(`the temperature field cannot be evaluated (${field.code}: ${field.message})`);
  const tolerance = TEMPERATURE_TOLERANCE * Math.max(1, Math.abs(reference));
  if (Math.abs(field.max - reference) <= tolerance && Math.abs(field.min - reference) <= tolerance) return null;
  const [referenceK, minK, maxK] = [kelvinOf(reference, scale), kelvinOf(field.min, scale), kelvinOf(field.max, scale)];
  const material = doc.materials[group];
  const stiffness = material === undefined ? null : elasticTable(material, group, referenceK, minK, maxK);
  if (stiffness !== null && 'code' in stiffness)
    return refusal(`the elastic constants of '${group}' are unusable over the field range (${stiffness.code}: ${stiffness.message})`);
  if (stiffness !== null && stiffness.rows.length > 1)
    return refusal(`E / nu of ${group} depend on temperature over the field range: C is not constant in the domain`);
  const found = seriesOf(doc, analysis, mesh, group, { referenceK, minK, maxK });
  if ('code' in found) return found;
  const temperature = new Map<number, number>();
  mesh.nodes.forEach(([id], index) => temperature.set(id, kelvinOf(field.values[index] ?? reference, scale)));
  const [series1, series2] = found.axes;
  const farthest = Math.abs(maxK - referenceK) >= Math.abs(minK - referenceK) ? maxK : minK;
  const fromMax = farthest > referenceK;
  const at = (series: AlphaSeries): number => series.alpha[fromMax ? series.alpha.length - 1 : 0] ?? Number.NaN;
  const items =
    found.unverified.length === 0
      ? []
      : [
          item(
            'FRC_THERMAL_CTE_UNVERIFIED',
            'warning',
            `the CTE of '${group}' is unverified: ${found.unverified.join('; ')}`,
            'review the CTE source before relying on K',
            [analysis.id],
          ),
        ];
  return {
    thermal: {
      temperature,
      referenceK,
      axisAngle: found.angle,
      axes: found.axes,
      ...(plane.state === 'plane_strain' ? { outOfPlane: { series: found.axis3, nu: plane.nu } } : {}),
    },
    alphaPerK: at(series1),
    alpha2PerK: at(series2),
    orthotropic: found.orthotropic,
    temperatureDependent: series1.kelvin.length > 1 || series2.kelvin.length > 1,
    referenceK,
    minK,
    maxK,
    items,
  };
}
