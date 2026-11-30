/** Checks of what acts inside the integration rings of compute_k_from_fe: loads, supports and other targets (mapped to mesh node sets), thermal strain, analysis type. */

import { minOf } from '@lib/arrayExtrema';
import type { AnalysisCase, FeMeshArtifact } from '@core/model/analysis';
import { setMembers } from '@core/model/materialLaws/combination';
import { isRefused, resolvePropertyModel } from '@core/model/propertyModelEval';
import type { CadDocument } from '@core/model/types';
import { keyedTargets } from '../hash/targets';
import { item, type Item } from '../fatigue/items';
import { temperatureIn } from '../thermomech/units';
import type { PlaneModel, RingResult } from './interactionIntegral';

const RADIUS_TOLERANCE = 1e-9;
const TEMPERATURE_TOLERANCE = 1e-9;
export const MIN_RINGS = 3;
/** Target key prefixes that carry a load, a support or an imposed displacement / temperature / contact (probes, refinements and limits do not). */
const ACTING_KEY = /^(C|L|B|V|K|CP|S)_/;

export interface Refusal {
  readonly code: string;
  readonly message: string;
}

export interface DomainChecks {
  /** FRC_LOAD_IN_DOMAIN / FRC_THERMAL_IN_DOMAIN: K would be wrong. */
  readonly refusals: Refusal[];
  /** FRC_LOAD_IN_DOMAIN_UNCHECKED: nothing to check against. */
  readonly items: Item[];
}

const nodesOf = (mesh: FeMeshArtifact, key: string): readonly number[] => mesh.nodeSets[key] ?? [];

/** Material groups of the plane elements. */
const groupsOf = (model: PlaneModel): string[] => [
  ...new Set(model.elements.map((element) => element.group).filter((group): group is string => group !== undefined)),
];

/** Numbers of the rings (of those that feed K: 2..n) whose weight q is > 0 at one of `nodes`. */
function ringsReaching(
  nodes: readonly number[],
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
): number[] {
  const radii = nodes.flatMap((id) => {
    const point = model.coords.get(id);
    return point === undefined ? [] : [Math.hypot(point[0] - tip[0], point[1] - tip[1])];
  });
  return rings.slice(1).flatMap((ring) => (radii.some((r) => r < ring.outerRadius * (1 - RADIUS_TOLERANCE)) ? [ring.ring] : []));
}

/** Human label of every load and support key: kind and name; any other target by its key. */
function labelsOf(analysis: AnalysisCase): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const load of Object.values(analysis.loads)) labels.set(`L_${load.id}`, `${load.kind} load '${load.name}'`);
  for (const support of Object.values(analysis.constraints)) labels.set(`C_${support.id}`, `${support.kind} support '${support.name}'`);
  return labels;
}

function inDomain(label: string, reached: readonly number[]): Refusal {
  const first = minOf(reached);
  const advice =
    first - 1 >= MIN_RINGS
      ? `use rings = ${first - 1} (the nearest ring it touches is ${first})`
      : 'enlarge the mesh around the tip or move the tip away so rings 2..n stay clear of it';
  return {
    code: 'FRC_LOAD_IN_DOMAIN',
    message: `${label} acts on nodes inside ring(s) ${reached.join(', ')}: its work is not in the domain integral, so K is not valid; ${advice}`,
  };
}

/** Targets of the case that act on the model (loads of the chosen load case, supports, contact, imposed displacement / temperature) against the rings. */
function targetChecks(
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
  caseName: string,
): DomainChecks {
  const refusals: Refusal[] = [];
  const unresolved: string[] = [];
  const labels = labelsOf(analysis);
  const otherCase = new Set(
    Object.values(analysis.loads)
      .filter((load) => load.loadCase !== caseName)
      .map((load) => `L_${load.id}`),
  );
  for (const target of keyedTargets(analysis).filter(({ key }) => ACTING_KEY.test(key) && !otherCase.has(key))) {
    const label = labels.get(target.key) ?? `target ${target.key}`;
    const nodes = nodesOf(mesh, target.key);
    if (nodes.length === 0) {
      unresolved.push(label);
      continue;
    }
    const reached = ringsReaching(nodes, model, tip, rings);
    if (reached.length > 0) refusals.push(inDomain(label, reached));
  }
  for (const id of analysis.loadOrder) {
    const load = analysis.loads[id];
    if (load !== undefined && load.target === undefined && load.loadCase === caseName) unresolved.push(`${load.kind} load '${load.name}'`);
  }
  const items =
    unresolved.length === 0
      ? []
      : [
          item(
            'FRC_LOAD_IN_DOMAIN_UNCHECKED',
            'warning',
            `no node set to check against the rings for: ${unresolved.join(', ')} (body forces and unresolved targets may act on the domain and are not in the integral)`,
            'keep those loads off the crack-tip region or review the K',
            [analysis.id],
          ),
        ];
  return { refusals, items };
}

const hasCte = (doc: CadDocument, group: string): boolean => {
  const record = { name: group, propertyModels: doc.materials[group]?.propertyModels ?? [] };
  return ['cte', 'thermalStrain'].some((property) => !isRefused(resolvePropertyModel(record, { property })));
};

/** A temperature field that differs from the reference strains a material that expands; the integral has no thermal term. */
function thermalRefusals(doc: CadDocument, analysis: AnalysisCase, model: PlaneModel): Refusal[] {
  const setup = analysis.thermomech;
  if (setup === undefined) return [];
  if (!groupsOf(model).some((group) => hasCte(doc, group))) return [];
  if (setup.field?.kind === 'uniform') {
    const [value, reference] = [temperatureIn(setup.field.value, 'K'), temperatureIn(setup.referenceTemperature, 'K')];
    if (value !== null && reference !== null && Math.abs(value - reference) <= TEMPERATURE_TOLERANCE * Math.max(1, Math.abs(reference)))
      return [];
  }
  return [
    {
      code: 'FRC_THERMAL_IN_DOMAIN',
      message:
        'the analysis loads the plate with a temperature field other than a uniform one at the reference temperature, and its material expands: the thermal strain term of the domain integral is not implemented, so K is not valid; use a uniform field at the reference temperature or a method with thermal strain',
    },
  ];
}

/**
 * What acts in the rings used for K (2..n).
 * @invariant targets of the chosen load case, supports, contact pairs, displacement steps and thermal BCs are mapped through the mesh node sets (L_, C_, CP_, S_, B_, V_, K_); a ring is affected when q > 0 at one of its nodes
 */
export function domainChecks(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  model: PlaneModel,
  tip: readonly [number, number],
  rings: readonly RingResult[],
  caseName: string,
): DomainChecks {
  const targets = targetChecks(analysis, mesh, model, tip, rings, caseName);
  return { refusals: [...targets.refusals, ...thermalRefusals(doc, analysis, model)], items: targets.items };
}

/** Refusal (FRC_ANALYSIS_TYPE_UNSUPPORTED) when the case is not a linear static solution: only static, thermo_static and nonlinear_static (small strain, no plasticity) qualify. */
export function analysisTypeRefusal(doc: CadDocument, analysis: AnalysisCase, groups: readonly string[]): Refusal | null {
  const refuse = (why: string): Refusal => ({
    code: 'FRC_ANALYSIS_TYPE_UNSUPPORTED',
    message: `analysis type '${analysis.type}'${why}: the interaction integral needs a linear-elastic static (static, thermo_static) solution`,
  });
  if (analysis.type === 'static' || analysis.type === 'thermo_static') return null;
  if (analysis.type !== 'nonlinear_static') return refuse('');
  if (analysis.nonlinear?.nlgeom === true) return refuse(' with large displacements (nlgeom)');
  const plastic = groups.some((group) => {
    const material = doc.materials[group];
    return material?.constitutiveSets?.some((set) => setMembers(set, material.materialModels ?? []).plastic !== undefined) === true;
  });
  return plastic ? refuse(' with a plastic material') : null;
}
