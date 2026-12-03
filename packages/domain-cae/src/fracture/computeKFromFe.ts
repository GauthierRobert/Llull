/** compute_k_from_fe (PHY-08 FR-FRC-03, TR-FRC-20): K_I, K_II and J of a 2D crack tip from a solved 05 analysis by the interaction integral. */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { AnalysisCase, FeArtifactPort, FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { elasticConstants, isElasticRefusal, propertyTemperatureK } from '../decks/elastic';
import { loadCasesOf } from '../decks/context';
import { stressPerMpa, toAnalysisLength, unitSystemFactors } from '../decks/units';
import { stepOfLoadCase } from '../results/fields';
import { caseOf } from '../shared/access';
import { trustedRecord } from '../shared/trust';
import { refuseFracture, type Refusal } from './codes';
import {
  energyRelease,
  interactionIntegral,
  isIntegralFailure,
  tipGroupOf,
  type PlaneElement,
  type PlaneModel,
  type RingResult,
  type TipSetup,
} from './interactionIntegral';
import { REVIEW_NOTE, type Item } from '../fatigue/items';
import { analysisTypeRefusal, domainChecks, MIN_RINGS } from './domainChecks';
import { isIsotropic, orthotropicElasticOf, type OrthotropicElastic } from './orthotropicMaterial';
import { orthotropicPlane, type OrthotropicPlane } from './orthotropicPlane';
import { axisAngleOf, thermalStrainOf, type ThermalStrain } from './thermalStrain';
import { planeBlockOf, type PlaneState } from './planeElements';
import type { Material2D } from './williams';

const DEFAULT_RINGS = 4;
const Z_TOLERANCE = 1e-9;
const DEFAULT_ANGLE_DEG = 0;
const DEFAULT_SPREAD_PCT = 5;

interface PlaneBlockModel {
  readonly model: PlaneModel;
  /** CPS blocks: plane stress; CPE blocks: plane strain (one state per mesh). */
  readonly state: PlaneState;
  /** Entity of the first 2D block: the material carrier. */
  readonly entityId: string;
}

/** 2D (CPS / CPE) elements of the mesh with the nodal displacements of the results step, or null when the mesh has no 2D block. */
function planeModelOf(
  mesh: FeMeshArtifact,
  displacements: Readonly<Record<string, readonly number[]>>,
  groupOf: (entityId: string) => string,
  thicknessOf: (entityId: string) => number | undefined,
): PlaneBlockModel | { readonly code: string; readonly message: string } | null {
  const elements: PlaneElement[] = [];
  let entityId: string | undefined;
  let state: PlaneState | undefined;
  for (const block of mesh.blocks) {
    const kind = planeBlockOf(block.type);
    if (kind === null) continue;
    if (state !== undefined && state !== kind.state)
      return { code: 'FRC_MESH_UNSUPPORTED', message: 'the mesh mixes plane-stress (CPS) and plane-strain (CPE) element blocks' };
    state = kind.state;
    entityId ??= block.entityId;
    const group = groupOf(block.entityId);
    const thickness = thicknessOf(block.entityId);
    for (const row of block.elements) elements.push({ type: kind.shape, nodes: row.slice(1), group, thickness });
  }
  if (entityId === undefined || state === undefined) return null;
  const used = new Set(elements.flatMap((element) => element.nodes));
  const planes = mesh.nodes.filter(([id]) => used.has(id)).map(([, , , z]) => z);
  if (planes.length > 0 && maxOf(planes) - minOf(planes) > Z_TOLERANCE * Math.max(1, Math.abs(maxOf(planes))))
    return { code: 'FRC_MESH_UNSUPPORTED', message: 'the 2D elements are not in one plane z = const' };
  const coords = new Map(mesh.nodes.map(([id, x, y]) => [id, [x, y] as const]));
  const displacement = new Map<number, readonly [number, number]>();
  for (const [key, values] of Object.entries(displacements))
    displacement.set(Number(key), [values[0] ?? Number.NaN, values[1] ?? Number.NaN]);
  return { model: { coords, displacement, elements }, state, entityId };
}

/** Smallest divisor of the spread, as a fraction of the ring's K scale E' max|grad u| sqrt(outer radius): a K of ~0 is not a spread. */
const SPREAD_FLOOR = 1e-3;

const spreadOf = (values: readonly number[], scale: number): number => {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const divisor = Math.max(Math.abs(mean), SPREAD_FLOOR * scale);
  return divisor === 0 ? 0 : (maxOf(values) - minOf(values)) / divisor;
};

/** Ring-to-ring spread (fraction) of the dominant mode over rings 2..n (ring 1 is the nearest to the singularity and not used). */
function ringSpread(rings: readonly RingResult[]): { spread: number; KI: number; KII: number } {
  const used = rings.slice(1);
  const mean = (pick: (ring: RingResult) => number): number => used.reduce((sum, ring) => sum + pick(ring), 0) / used.length;
  const [KI, KII] = [mean((ring) => ring.KI), mean((ring) => ring.KII)];
  const dominant = Math.abs(KI) >= Math.abs(KII) ? used.map((ring) => ring.KI) : used.map((ring) => ring.KII);
  return {
    spread: spreadOf(
      dominant,
      mean((ring) => ring.scale),
    ),
    KI,
    KII,
  };
}

const NO_MATERIAL = 'entity:';

/** Material group of a mesh block: its material id, or a marker naming the entity that has none. */
const groupOfEntity =
  (doc: CadDocument) =>
  (entityId: string): string => {
    const materialId = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId]?.materialId : undefined;
    return materialId !== undefined && Object.hasOwn(doc.materials, materialId) ? materialId : `${NO_MATERIAL}${entityId}`;
  };

/** Plane-stress / plane-strain thickness of a part (document units) when the analysis states one. */
const thicknessOfPart =
  (analysis: AnalysisCase) =>
  (entityId: string): number | undefined => {
    const part = Object.hasOwn(analysis.parts, entityId) ? analysis.parts[entityId] : undefined;
    return part?.kind === 'plane_stress' || part?.kind === 'plane_strain' ? part.thickness : undefined;
  };

interface Elastic {
  readonly MPa: { readonly E: number; readonly nu: number };
  /** Material in the analysis stress unit, in the state of the 2D elements (CPS plane stress, CPE plane strain). */
  readonly analysis: Material2D;
  /** An elastic_orthotropic / elastic_transversely_isotropic default set (constants in MPa); its isotropic limit (`isIsotropic`) takes the isotropic path with E1, nu12. */
  readonly orthotropic?: OrthotropicElastic;
}

function materialOf(doc: CadDocument, group: string, analysisCase: AnalysisCase, state: PlaneState): Elastic | string {
  const material = Object.hasOwn(doc.materials, group) ? doc.materials[group] : undefined;
  if (material === undefined) return `entity '${group.slice(NO_MATERIAL.length)}' has no material (assign_material)`;
  const kelvin = propertyTemperatureK(analysisCase);
  const perMpa = stressPerMpa(analysisCase.unitSystem);
  const ortho = orthotropicElasticOf(material, group, kelvin);
  if (ortho !== null) {
    if ('message' in ortho) return ortho.message;
    const { E1, nu12 } = ortho.constants;
    return { MPa: { E: E1, nu: nu12 }, analysis: { E: E1 * perMpa, nu: nu12, state }, orthotropic: ortho };
  }
  const elastic = elasticConstants(material, group, kelvin);
  if (isElasticRefusal(elastic)) return `${elastic.code}: ${elastic.message}`;
  return { MPa: { E: elastic.E, nu: elastic.nu }, analysis: { E: elastic.E * perMpa, nu: elastic.nu, state } };
}

/** Summary tail naming the thermal strain used, empty without one. */
const thermalSuffix = (thermal: ThermalStrain | null): string =>
  thermal === null
    ? ''
    : `; thermal strain alpha = ${thermal.alphaPerK.toExponential(3)}${thermal.orthotropic ? ` / ${thermal.alpha2PerK.toExponential(3)}` : ''} /K${thermal.temperatureDependent ? ' (temperature dependent, secant)' : ''}, T ${thermal.minK.toPrecision(5)}..${thermal.maxK.toPrecision(5)} K`;

interface ThermalData {
  readonly alphaPerK: number;
  readonly alpha2PerK: number;
  readonly orthotropic: boolean;
  readonly temperatureDependent: boolean;
  readonly referenceK: number;
  readonly minK: number;
  readonly maxK: number;
}

/** `data.thermal` of the result, null without a thermal strain. */
const thermalData = (thermal: ThermalStrain | null): ThermalData | null =>
  thermal === null
    ? null
    : {
        alphaPerK: thermal.alphaPerK,
        alpha2PerK: thermal.alpha2PerK,
        orthotropic: thermal.orthotropic,
        temperatureDependent: thermal.temperatureDependent,
        referenceK: thermal.referenceK,
        minK: thermal.minK,
        maxK: thermal.maxK,
      };

/** Orthotropic plane model of the tip material in the crack frame (analysis stress units), null for the isotropic path, a reason when it cannot be built. */
function orthotropicOf(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  elastic: Elastic,
  crack: { readonly group: string; readonly angle: number; readonly state: PlaneState },
): { readonly plane: OrthotropicPlane; readonly axisAngle: number } | string | null {
  const ortho = elastic.orthotropic;
  if (ortho === undefined || isIsotropic(ortho.constants)) return null;
  const axisAngle = axisAngleOf(doc, analysis, mesh, crack.group, 'an orthotropic stiffness');
  if (typeof axisAngle === 'string') return axisAngle;
  const factor = stressPerMpa(analysis.unitSystem);
  const { constants: c } = ortho;
  const scaled = {
    ...c,
    E1: c.E1 * factor,
    E2: c.E2 * factor,
    E3: c.E3 * factor,
    G12: c.G12 * factor,
    G13: c.G13 * factor,
    G23: c.G23 * factor,
  };
  const plane = orthotropicPlane(scaled, crack.state, axisAngle - crack.angle);
  return typeof plane === 'string' ? plane : { plane, axisAngle };
}

/** `data.material` of the result: E, nu (isotropic) or the orthotropic constants and the angle of material axis 1 from +x. */
const materialData = (elastic: Elastic, axisAngle: number | undefined): Record<string, unknown> =>
  elastic.orthotropic === undefined || axisAngle === undefined
    ? { E: elastic.MPa.E, nu: elastic.MPa.nu, unit: 'MPa' }
    : { kind: 'orthotropic', ...elastic.orthotropic.constants, axisAngleDeg: (axisAngle * 180) / Math.PI, unit: 'MPa' };

interface Stiffness {
  readonly elastic: Elastic;
  readonly thermal: ThermalStrain | null;
  readonly anisotropic: { readonly plane: OrthotropicPlane; readonly axisAngle: number } | null;
}

/** Material constants, thermal strain and (orthotropic) plane model of the tip material, or the refusal of the first that cannot be built. */
function stiffnessOf(
  doc: CadDocument,
  analysis: AnalysisCase,
  mesh: FeMeshArtifact,
  artifacts: FeArtifactPort | null,
  crack: { readonly group: string; readonly angle: number; readonly state: PlaneState },
): Stiffness | Refusal {
  const elastic = materialOf(doc, crack.group, analysis, crack.state);
  if (typeof elastic === 'string') return { code: 'FRC_PARAMS_INVALID', message: elastic };
  const thermal = thermalStrainOf(doc, analysis, mesh, crack.group, artifacts, {
    state: crack.state,
    nu: elastic.MPa.nu,
    ...(elastic.orthotropic === undefined ? {} : { orthotropic: elastic.orthotropic }),
  });
  if (thermal !== null && 'code' in thermal) return thermal;
  const anisotropic = orthotropicOf(doc, analysis, mesh, elastic, crack);
  if (typeof anisotropic === 'string')
    return { code: 'FRC_PARAMS_INVALID', message: `orthotropic stiffness of '${crack.group}': ${anisotropic}` };
  return { elastic, thermal, anisotropic };
}

interface Concluded {
  readonly found: readonly RingResult[];
  readonly setup: TipSetup;
  readonly anisotropic: { readonly plane: OrthotropicPlane; readonly axisAngle: number } | null;
  readonly thermal: ThermalStrain | null;
  readonly elastic: Elastic;
  readonly checks: { readonly items: readonly Item[] };
  readonly state: PlaneState;
  readonly loadCase: string;
  readonly rings: number;
  readonly maxSpreadPct: number;
  readonly unitSystem: AnalysisCase['unitSystem'];
}

/** The ring-spread acceptance, the half-model / orthotropic check and the unit conversion of the result: a refusal or the summary and data of the report. */
function concludeK(c: Concluded): Refusal | { readonly summary: string; readonly data: Record<string, unknown> } {
  const { found, setup, anisotropic, thermal, elastic, checks, unitSystem } = c;
  const { spread, KI, KII } = ringSpread(found);
  const spreadPct = spread * 100;
  if (!Number.isFinite(KI) || !Number.isFinite(KII) || !Number.isFinite(spreadPct))
    return {
      code: 'FRC_CONTOUR_SPREAD',
      message: 'the interaction integral is not finite (check the CTE table, the temperature field and the displacements)',
    };
  if (spreadPct > c.maxSpreadPct)
    return {
      code: 'FRC_CONTOUR_SPREAD',
      message: `ring spread ${spreadPct.toPrecision(3)} % exceeds ${c.maxSpreadPct} % (rings 2..${c.rings}); refine the mesh at the tip`,
    };
  if (anisotropic !== null && !anisotropic.plane.aligned && found.some((ring) => ring.half))
    return {
      code: 'FRC_SYMMETRY_UNSUPPORTED',
      message:
        'a symmetric half-model needs the material axes along the crack axes (a16 = a26 = 0): the crack line is not a symmetry line of this orthotropic material; mesh the full plate',
    };
  const factors = unitSystemFactors(unitSystem);
  const toK = (value: number): number => (value / stressPerMpa(unitSystem)) * Math.sqrt(factors.metresPerLength);
  const toJ = (value: number): number => (value / stressPerMpa(unitSystem)) * 1e6 * factors.metresPerLength;
  const J_NPerM = toJ(energyRelease(setup, KI, KII));
  const [KIOut, KIIOut] = [toK(KI), toK(KII)];
  const halfModel = found.some((ring) => ring.half);
  return {
    summary: `compute_k_from_fe: K_I = ${KIOut.toPrecision(6)}, K_II = ${KIIOut.toPrecision(6)} MPa sqrt(m), J = ${J_NPerM.toPrecision(6)} N/m (${c.state.replace('_', ' ')}, ${c.rings} rings, spread ${spreadPct.toPrecision(3)} %, load case ${c.loadCase}${halfModel ? '; symmetric half-model: K_I = 2 x half, K_II = 0 by symmetry' : ''}${thermalSuffix(thermal)}). ${REVIEW_NOTE}`,
    data: {
      front: [{ s: 0, KI: KIOut, KII: KIIOut, KIII: 0, J: J_NPerM }],
      KIMPaSqrtM: KIOut,
      KIIMPaSqrtM: KIIOut,
      J_NPerM,
      rings: found.map((ring) => ({
        ring: ring.ring,
        KI: toK(ring.KI),
        KII: toK(ring.KII),
        J_NPerM: toJ(ring.J),
        elements: ring.elements,
      })),
      ringSpreadPct: spreadPct,
      state: c.state,
      material: materialData(elastic, anisotropic?.axisAngle),
      method: 'interaction_integral',
      halfModel,
      thermal: thermalData(thermal),
      items: checks.items,
      unverified: checks.items.some((entry) => entry.severity !== 'info'),
      reviewRequired: true,
    },
  };
}

/**
 * @affects nothing; read-only, data { front: [{ s, KI, KII, KIII, J }], KIMPaSqrtM, KIIMPaSqrtM, J_NPerM, rings[], ringSpreadPct, halfModel, thermal: { alphaPerK, alpha2PerK, orthotropic, temperatureDependent, referenceK, minK, maxK } | null, state: 'plane_stress' | 'plane_strain' (the element family of the mesh), material, items, unverified, reviewRequired: true }
 * @invariant 2D domain form over rings 1..n (q = 1 within k d0 of the tip, 0 at (k + 2) d0); K from rings 2..n by E' / 2 I with Williams auxiliary fields (isotropic) or [2 c11, c12; c12, 2 c22] K = I with Sih-Paris-Irwin fields (orthotropic set);
 *   J = (K_I^2 + K_II^2) / E' (orthotropic: c11 K_I^2 + c12 K_I K_II + c22 K_II^2); stresses recomputed from the nodal displacements; the crack faces must be traction-free and seamed; K_III = 0 (2D)
 * @failure unknown analysis -> FRC_ANALYSIS_NOT_FOUND; stale results -> FRC_RESULTS_STALE; no verified results / DISP field -> FRC_RESULTS_MISSING;
 *   unknown load case / bad params -> FRC_PARAMS_INVALID; no 2D (CPS / CPE) block; CPS and CPE blocks mixed -> FRC_MESH_UNSUPPORTED; tip not a node -> FRC_TIP_NOT_FOUND;
 *   an orthotropic set that is not positive definite, or a rotated part with an orthotropic stiffness and no set_material_orientation -> FRC_PARAMS_INVALID; an orthotropic half-model with the material axes off the crack axes -> FRC_SYMMETRY_UNSUPPORTED;
 *   crack not seamed -> FRC_NO_CRACK_SEAM; a ring reaching the free mesh boundary -> FRC_RING_OUTSIDE_MESH; ring domain across materials -> FRC_MULTI_MATERIAL_DOMAIN; analysis type other than static / thermo_static / small-strain elastic nonlinear_static -> FRC_ANALYSIS_TYPE_UNSUPPORTED; a load / support / contact / imposed displacement or temperature on nodes inside rings 2..n, -> FRC_LOAD_IN_DOMAIN; an orthotropic stiffness given as directional property models or without literal constants under a thermal field, an incomplete / out-of-plane orthotropic CTE, E / nu depending on temperature over the field range, a rotated part with an orthotropic CTE and no set_material_orientation, mesh parts of one material with different orientations, a CTE without a stated basis or a temperature field that cannot be evaluated at the mesh nodes -> FRC_THERMAL_IN_DOMAIN; a non-finite K -> FRC_CONTOUR_SPREAD; ring across parts of different plane-stress thickness -> FRC_THICKNESS_VARIES; free edge on the crack line ahead of the tip (symmetric half-model) without a symmetry support on every node, a non-axis-aligned crack line there -> FRC_SYMMETRY_UNSUPPORTED; ring spread above maxSpreadPct -> FRC_CONTOUR_SPREAD (all refusals leave the document unchanged)
 */
export const computeKFromFe = defineCommand({
  name: 'compute_k_from_fe',
  annotations: { readOnly: true },
  description:
    'Stress intensity factors K_I, K_II (MPa sqrt(m)) and J (N/m) of a 2D crack tip from a SOLVED FE analysis by the interaction integral (domain form; Williams auxiliary fields for an isotropic material, Sih-Paris-Irwin anisotropic fields for an orthotropic one). ' +
    'The analysis mesh must contain 2D elements (CPS3/4/6/8 plane stress or CPE3/4/6/8 plane strain, not mixed; set_part_idealization plane_strain meshes CPE) whose crack is SEAMED (duplicate nodes on the two crack faces, no element crossing the crack line) with a NODE at the crack tip, ' +
    'traction-free crack faces, one thickness and no load or support inside the integration rings (loads and supports are checked through the mesh node sets and flagged refused FRC_LOAD_IN_DOMAIN naming the rings; body forces / loads without a node set stay unchecked, flagged unverified). ' +
    'A thermo_static analysis whose temperature field strains a material is supported (uniform, expression, table or thermal-result field, evaluated at the mesh nodes and interpolated to the Gauss points): ' +
    'the CTE may be isotropic or orthotropic in plane (directions 1 and 2 of the cte models; axis 1 = document X unless set_material_orientation), constant or temperature dependent (secant CTE about the reference, the same table the solver deck gets); ' +
    'in plane strain the in-plane eigenstrain is eps_th + nu alpha_3 dT I (alpha_3 = the out-of-plane CTE: the isotropic one, or direction 3 of an orthotropic CTE); the integral uses the mechanical strain (total - eigenstrain) and adds the thermal domain term sigma_aux_ij d(eps*_ij)/dT dT/dx1 (eps* = the plane-strain eigenstrain in plane strain, eps_th in plane stress) (includes the d alpha / dT part). The stiffness must stay constant over the field range: E / nu depending on temperature over the field, an orthotropic stiffness whose parameters are not literal constants (a thermal field needs them constant), an orthotropic stiffness given as directional E / nu / G property models, an incomplete or out-of-plane orthotropic CTE, a rotated part with an orthotropic CTE and no orientation (call set_material_orientation), parts of one material with different orientations, a CTE without a stated basis or a field that cannot be evaluated is refused FRC_THERMAL_IN_DOMAIN. ' +
    'A symmetric half-model is supported for MODE I only: when the free edge on the crack line ahead of the tip carries a symmetry support (kind symmetry, or a displacement support fixing only the normal dof) on every node, K_I is twice the half-domain integral and K_II = 0 by symmetry (data.halfModel true); any other support on that edge, a crack line not aligned with x or y, is refused FRC_SYMMETRY_UNSUPPORTED (an info item FRC_HALF_MODEL_MODE_I records it; mesh the full plate for mixed mode). ' +
    'ORTHOTROPIC STIFFNESS: a material whose default constitutive set is elastic_orthotropic or elastic_transversely_isotropic (constants at the property temperature; material axis 1 = document X unless set_material_orientation, axis 3 = out of plane) is read with the anisotropic fields (plane stress: compliances a_ij; plane strain: b_ij = a_ij - a_i3 a_j3 / a33; K from [2 c11, c12; c12, 2 c22] K = M, J = c11 K_I^2 + c12 K_I K_II + c22 K_II^2); a half-model there needs the axes along the crack axes; the rotated part without set_material_orientation is refused FRC_PARAMS_INVALID; a set whose constants are isotropic to 1e-9 takes the isotropic path. fea_solve cannot solve an orthotropic stiffness yet (the deck writer refuses it, FEA_MATERIAL_ELASTIC_UNSUPPORTED): such results must come from fea_import_results of an external CalculiX .frd; and set_material_orientation exists only for thermo_static cases, so a rotated orthotropic axis is not reachable in a static 2D analysis. ' +
    'Only static, thermo_static and small-strain elastic nonlinear_static analyses; E and nu (or the orthotropic constants) come from the material of the 2D part. ' +
    'Give analysisId, the crack `tip` {x, y} in document units, and `crackAngleDeg` (direction the crack would grow (away from its faces), degrees from +x; ' +
    'the crack faces lie BEHIND the tip). The state follows the elements: plane stress (CPS, E-prime = E) or plane strain (CPE, E-prime = E / (1 - nu^2), Kolosov kappa = 3 - 4 nu). E and nu are taken at the analysis property temperature. `rings` (default 4, >= 3) are nested domains; K is the mean of rings 2..n and ' +
    'the command refuses (FRC_CONTOUR_SPREAD) when their spread exceeds maxSpreadPct (default 5). Returns data { front[{ s, KI, KII, KIII, J }], rings[], ringSpreadPct }. ' +
    'Seaming the crack into the mesh (fe_seam cracks) is not built yet: the mesh must already carry it.',
  params: z.object({
    analysisId: z.string().describe('Id of a solved FE analysis (fea_mesh + fea_solve done on this machine).'),
    tip: z
      .object({ x: z.number().describe('x in document length units.'), y: z.number().describe('y in document length units.') })
      .describe('Crack tip position in document length units (a mesh node); the model plane is z = const.'),
    crackAngleDeg: z
      .number()
      .optional()
      .describe('Direction of the crack ahead of the tip, degrees from +x (default 0: the crack faces lie along -x).'),
    loadCase: z.string().optional().describe('Load case name (default: the first load case of the analysis).'),
    rings: z.number().int().min(MIN_RINGS).max(12).optional().describe('Number of nested integration domains (3..12, default 4).'),
    maxSpreadPct: z.number().positive().optional().describe('Largest accepted ring-to-ring spread of the dominant K, percent (default 5).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, paths: string[] = []): CommandResult =>
      refuseFracture(doc, 'compute_k_from_fe', code, message, [params.analysisId], paths);
    const analysis = caseOf(doc, params.analysisId);
    if (analysis === undefined) return fail('FRC_ANALYSIS_NOT_FOUND', `no analysis '${params.analysisId}'`, ['analysisId']);
    const unsupported = analysisTypeRefusal(doc, analysis, []);
    if (unsupported !== null) return fail(unsupported.code, unsupported.message, ['analysisId']);
    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    if (trust.state === 'stale')
      return fail('FRC_RESULTS_STALE', `the results of analysis '${params.analysisId}' are stale: re-run fea_solve`);
    const [mesh, results]: [FeMeshArtifact | null, FeResultsArtifact | null] = [trust.meshArtifact, trust.resultsArtifact];
    if (trust.state !== 'solved' || mesh === null || results === null)
      return fail(
        'FRC_RESULTS_MISSING',
        `analysis '${params.analysisId}' has no verified results on this machine${trust.problem === null ? '' : `: ${trust.problem.message}`}`,
      );
    const names = loadCasesOf(analysis).map((entry) => entry.name);
    const index = params.loadCase === undefined ? 0 : names.indexOf(params.loadCase);
    if (index < 0) return fail('FRC_PARAMS_INVALID', `no load case '${params.loadCase}' (have ${names.join(', ')})`, ['loadCase']);
    const displacements = stepOfLoadCase(results, index, analysis)?.fields['DISP']?.values;
    if (displacements === undefined) return fail('FRC_RESULTS_MISSING', `the results have no DISP field for load case '${names[index]}'`);
    const plane = planeModelOf(mesh, displacements, groupOfEntity(doc), thicknessOfPart(analysis));
    if (plane !== null && 'code' in plane) return fail(plane.code, plane.message);
    if (plane === null) return fail('FRC_MESH_UNSUPPORTED', 'the mesh has no 2D element block (CPS3/4/6/8 or CPE3/4/6/8)');
    const plastic = analysisTypeRefusal(doc, analysis, [...new Set(plane.model.elements.map((element) => element.group ?? ''))]);
    if (plastic !== null) return fail(plastic.code, plastic.message);
    const [rings, maxSpreadPct] = [params.rings ?? DEFAULT_RINGS, params.maxSpreadPct ?? DEFAULT_SPREAD_PCT];
    const { unitSystem } = analysis;
    const tip = [toAnalysisLength(doc, unitSystem, params.tip.x), toAnalysisLength(doc, unitSystem, params.tip.y)] as const;
    const atTip = tipGroupOf(plane.model, tip);
    if ('code' in atTip) return fail(atTip.code, atTip.message, atTip.code === 'FRC_TIP_NOT_FOUND' ? ['tip'] : []);
    const angle = ((params.crackAngleDeg ?? DEFAULT_ANGLE_DEG) * Math.PI) / 180;
    const stiffness = stiffnessOf(doc, analysis, mesh, ctx?.feaArtifacts ?? null, { group: atTip.group ?? '', angle, state: plane.state });
    if ('code' in stiffness) return fail(stiffness.code, stiffness.message);
    const { elastic, thermal, anisotropic } = stiffness;
    const material = elastic.analysis;
    const setup = { tip, angle, material, ...(anisotropic === null ? {} : { orthotropic: anisotropic.plane }) };
    const found = interactionIntegral(thermal === null ? plane.model : { ...plane.model, thermal: thermal.thermal }, setup, rings);
    if (isIntegralFailure(found)) return fail(found.code, found.message, found.code === 'FRC_TIP_NOT_FOUND' ? ['tip'] : []);
    const checks = domainChecks(analysis, mesh, plane.model, { tip, angle }, found, names[index] ?? '', thermal);
    const [firstRefusal] = checks.refusals;
    if (firstRefusal !== undefined) return fail(firstRefusal.code, checks.refusals.map((refusal) => refusal.message).join('; '));
    const concluded = concludeK({
      found,
      setup,
      anisotropic,
      thermal,
      elastic,
      checks,
      state: plane.state,
      loadCase: names[index] ?? '',
      rings,
      maxSpreadPct,
      unitSystem,
    });
    return 'code' in concluded ? fail(concluded.code, concluded.message) : report(doc, concluded.summary, concluded.data);
  },
});
