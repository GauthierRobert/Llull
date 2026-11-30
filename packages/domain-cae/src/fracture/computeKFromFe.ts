/** compute_k_from_fe (PHY-08 FR-FRC-03, TR-FRC-20): K_I, K_II and J of a 2D crack tip from a solved 05 analysis by the interaction integral. */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { elasticConstants, isElasticRefusal, ROOM_TEMPERATURE_K } from '../decks/elastic';
import { loadCasesOf } from '../decks/context';
import { stressPerMpa, toAnalysisLength, unitSystemFactors } from '../decks/units';
import { stepOfLoadCase } from '../results/fields';
import { caseOf } from '../shared/access';
import { trustedRecord } from '../shared/trust';
import { refuseFracture } from './codes';
import { interactionIntegral, isIntegralFailure, type PlaneElement, type PlaneModel, type RingResult } from './interactionIntegral';
import { isPlaneElementType } from './planeElements';
import type { Material2D } from './williams';

const MIN_RINGS = 3;
const DEFAULT_RINGS = 4;
const DEFAULT_ANGLE_DEG = 0;
const DEFAULT_SPREAD_PCT = 5;

interface PlaneBlockModel {
  readonly model: PlaneModel;
  /** Entity of the first 2D block: the material carrier. */
  readonly entityId: string;
}

/** 2D (CPS) elements of the mesh with the nodal displacements of the results step, or null when the mesh has no 2D block. */
function planeModelOf(mesh: FeMeshArtifact, displacements: Readonly<Record<string, readonly number[]>>): PlaneBlockModel | null {
  const elements: PlaneElement[] = [];
  let entityId: string | undefined;
  for (const block of mesh.blocks) {
    if (!isPlaneElementType(block.type)) continue;
    entityId ??= block.entityId;
    for (const row of block.elements) elements.push({ type: block.type, nodes: row.slice(1) });
  }
  if (entityId === undefined) return null;
  const coords = new Map(mesh.nodes.map(([id, x, y]) => [id, [x, y] as const]));
  const displacement = new Map<number, readonly [number, number]>();
  for (const [key, values] of Object.entries(displacements))
    displacement.set(Number(key), [values[0] ?? Number.NaN, values[1] ?? Number.NaN]);
  return { model: { coords, displacement, elements }, entityId };
}

const spreadOf = (values: readonly number[]): number => {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return mean === 0 ? 0 : (maxOf(values) - minOf(values)) / Math.abs(mean);
};

/** Ring-to-ring spread (fraction) of the dominant mode over rings 2..n (ring 1 is the nearest to the singularity and not used). */
function ringSpread(rings: readonly RingResult[]): { spread: number; KI: number; KII: number } {
  const used = rings.slice(1);
  const mean = (pick: (ring: RingResult) => number): number => used.reduce((sum, ring) => sum + pick(ring), 0) / used.length;
  const [KI, KII] = [mean((ring) => ring.KI), mean((ring) => ring.KII)];
  const dominant = Math.abs(KI) >= Math.abs(KII) ? used.map((ring) => ring.KI) : used.map((ring) => ring.KII);
  return { spread: spreadOf(dominant), KI, KII };
}

function materialOf(doc: CadDocument, entityId: string, state: Material2D['state']): Material2D | string {
  const materialId = Object.hasOwn(doc.entities, entityId) ? doc.entities[entityId]?.materialId : undefined;
  const material = materialId !== undefined && Object.hasOwn(doc.materials, materialId) ? doc.materials[materialId] : undefined;
  if (materialId === undefined || material === undefined) return `entity '${entityId}' has no material (assign_material)`;
  const elastic = elasticConstants(material, materialId, ROOM_TEMPERATURE_K);
  return isElasticRefusal(elastic) ? `${elastic.code}: ${elastic.message}` : { E: elastic.E, nu: elastic.nu, state };
}

/**
 * @affects nothing; read-only, data { front: [{ s, KI, KII, KIII, J }], KIMPaSqrtM, KIIMPaSqrtM, J_NPerM, rings[], ringSpreadPct, state, material }
 * @invariant 2D domain form over rings 1..n (q = 1 within k d0 of the tip, 0 at (k + 2) d0); K from rings 2..n by E' / 2 I with Williams auxiliary fields;
 *   J = (K_I^2 + K_II^2) / E'; stresses recomputed from the nodal displacements; the crack faces must be traction-free and seamed; K_III = 0 (2D)
 * @failure unknown analysis -> FRC_ANALYSIS_NOT_FOUND; stale results -> FRC_RESULTS_STALE; no verified results / DISP field -> FRC_RESULTS_MISSING;
 *   unknown load case / bad params -> FRC_PARAMS_INVALID; no 2D (CPS) block -> FRC_MESH_UNSUPPORTED; tip not a node -> FRC_TIP_NOT_FOUND;
 *   crack not seamed -> FRC_NO_CRACK_SEAM; ring spread above maxSpreadPct -> FRC_CONTOUR_SPREAD (all refusals leave the document unchanged)
 */
export const computeKFromFe = defineCommand({
  name: 'compute_k_from_fe',
  annotations: { readOnly: true },
  description:
    'Stress intensity factors K_I, K_II (MPa sqrt(m)) and J (N/m) of a 2D crack tip from a SOLVED FE analysis by the interaction integral (domain form, Williams auxiliary fields). ' +
    'The analysis mesh must contain 2D elements (CPS3/4/6/8) whose crack is SEAMED (duplicate nodes on the two crack faces, no element crossing the crack line) with a NODE at the crack tip, ' +
    'traction-free crack faces and no load inside the integration rings; E and nu come from the material of the 2D part. ' +
    'Give analysisId, the crack `tip` {x, y} in document units, and `crackAngleDeg` (direction the crack would grow (away from its faces), degrees from +x; ' +
    'the crack faces lie BEHIND the tip). `state` plane_stress (default, CPS) or plane_strain. `rings` (default 4, >= 3) are nested domains; K is the mean of rings 2..n and ' +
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
    state: z
      .enum(['plane_stress', 'plane_strain'])
      .optional()
      .describe('plane_stress (CPS elements, default) or plane_strain (thick plate idealization).'),
    rings: z.number().int().min(MIN_RINGS).max(12).optional().describe('Number of nested integration domains (3..12, default 4).'),
    maxSpreadPct: z.number().positive().optional().describe('Largest accepted ring-to-ring spread of the dominant K, percent (default 5).'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, paths: string[] = []): CommandResult =>
      refuseFracture(doc, 'compute_k_from_fe', code, message, [params.analysisId], paths);
    const analysis = caseOf(doc, params.analysisId);
    if (analysis === undefined) return fail('FRC_ANALYSIS_NOT_FOUND', `no analysis '${params.analysisId}'`, ['analysisId']);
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
    const plane = planeModelOf(mesh, displacements);
    if (plane === null) return fail('FRC_MESH_UNSUPPORTED', 'the mesh has no 2D element block (CPS3, CPS4, CPS6, CPS8)');
    const [rings, maxSpreadPct] = [params.rings ?? DEFAULT_RINGS, params.maxSpreadPct ?? DEFAULT_SPREAD_PCT];
    const material = materialOf(doc, plane.entityId, params.state ?? 'plane_stress');
    if (typeof material === 'string') return fail('FRC_PARAMS_INVALID', material);
    const { unitSystem } = analysis;
    const tip = [toAnalysisLength(doc, unitSystem, params.tip.x), toAnalysisLength(doc, unitSystem, params.tip.y)] as const;
    const found = interactionIntegral(
      plane.model,
      { tip, angle: ((params.crackAngleDeg ?? DEFAULT_ANGLE_DEG) * Math.PI) / 180, material },
      rings,
    );
    if (isIntegralFailure(found)) return fail(found.code, found.message, found.code === 'FRC_TIP_NOT_FOUND' ? ['tip'] : []);
    const { spread, KI, KII } = ringSpread(found);
    const spreadPct = spread * 100;
    if (spreadPct > maxSpreadPct)
      return fail(
        'FRC_CONTOUR_SPREAD',
        `ring spread ${spreadPct.toPrecision(3)} % exceeds ${maxSpreadPct} % (rings 2..${rings}); refine the mesh at the tip`,
      );
    const factors = unitSystemFactors(unitSystem);
    const toK = (value: number): number => (value / stressPerMpa(unitSystem)) * Math.sqrt(factors.metresPerLength);
    const E = material.state === 'plane_strain' ? material.E / (1 - material.nu * material.nu) : material.E;
    const J = (KI * KI + KII * KII) / E;
    const J_NPerM = (J / stressPerMpa(unitSystem)) * 1e6 * factors.metresPerLength;
    const [KIOut, KIIOut] = [toK(KI), toK(KII)];
    return report(
      doc,
      `compute_k_from_fe: K_I = ${KIOut.toPrecision(6)}, K_II = ${KIIOut.toPrecision(6)} MPa sqrt(m), J = ${J_NPerM.toPrecision(6)} N/m (${material.state}, ${rings} rings, spread ${spreadPct.toPrecision(3)} %, load case ${names[index]}).`,
      {
        front: [{ s: 0, KI: KIOut, KII: KIIOut, KIII: 0, J: J_NPerM }],
        KIMPaSqrtM: KIOut,
        KIIMPaSqrtM: KIIOut,
        J_NPerM,
        rings: found.map((ring) => ({ ring: ring.ring, KI: toK(ring.KI), KII: toK(ring.KII), elements: ring.elements })),
        ringSpreadPct: spreadPct,
        state: material.state,
        material: { E: material.E, nu: material.nu, unit: 'MPa' },
        method: 'interaction_integral',
      },
    );
  },
});
