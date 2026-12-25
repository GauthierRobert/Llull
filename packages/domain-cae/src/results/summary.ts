/** Summaries of artifacts (05 §4.1): what `record_fe_mesh` / `record_fea_results` recompute and compare with the agent's summary. */

import type { FeMeshArtifact, FeResultsArtifact, MeshSummary, ResultsSummary } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { significantNumber } from '@lib/compactNumber';
import { toMetres } from '@core/model/units';
import { loadCasesOf } from '../decks/context';
import { analysisLengthMetres } from '../shared/defaults';
import { caseOf } from '../shared/access';
import { nonlinearSummary } from '../nonlinear/summary';
import { creepSummary } from '../creep/summary';
import { amSummary } from '../process/diagnostics';
import { thermalResultsSummary } from '../thermal/summary';
import { transientResults } from '../thermomech/transientSummary';
import { maxOverNodes, magnitude, nodeCoordinates, nodeEntities, stepOfLoadCase, vonMises } from './fields';
import { firstElasticFrequencyHz } from './eigenReport';
import { meshQuality } from './meshQuality';
import { isDynamicType } from '../dynamics/quantities';
import { dynamicResultsSummary } from '../dynamics/summary';

/** Fewest beam elements over a span that are not flagged (05 FR-FEA-09: fewer than 2 elements over the span). */
const BEAM_MIN_ELEMENTS = 2;

/**
 * Summary of a mesh artifact: node and element counts per type, tet quality and inverted-element warning.
 * @invariant deterministic and pure; `faceMap` is empty (the face-to-surface map is a mesher-side product, not stored in the artifact)
 */
export function meshSummary(mesh: FeMeshArtifact, meshHash: string): MeshSummary {
  const elements: Record<string, number> = {};
  for (const block of mesh.blocks) elements[block.type] = (elements[block.type] ?? 0) + block.elements.length;
  const quality = meshQuality(mesh);
  const coarse = mesh.blocks
    .filter((block) => block.type.startsWith('B') && block.elements.length < BEAM_MIN_ELEMENTS)
    .map(
      (block) =>
        `FEA_MESH_ADEQUACY: beam '${block.entityId}' has ${block.elements.length} element(s) over its span (needs at least ${BEAM_MIN_ELEMENTS}): lower globalSize`,
    );
  return {
    meshHash,
    inputHash: mesh.inputHash,
    mesher: mesh.mesher,
    mesherVersion: mesh.mesherVersion,
    nodes: mesh.nodes.length,
    elements,
    quality,
    warnings: [...(quality.inverted > 0 ? [`FEA_MESH_INVERTED: ${quality.inverted} element(s) with scaled Jacobian <= 0`] : []), ...coarse],
    faceMap: mesh.faceMap ?? [],
  };
}

/** ` (6 rigid-body, first vibration 1329 Hz)` when the lowest modes are the part drifting, else ''. */
function rigidNote(frequenciesHz: readonly number[]): string {
  const first = firstElasticFrequencyHz(frequenciesHz);
  const rigid = first === undefined ? frequenciesHz.length : frequenciesHz.filter((frequency) => frequency < first).length;
  if (rigid === 0) return '';
  return first === undefined ? ' (all rigid-body)' : ` (${rigid} rigid-body, first vibration ${significantNumber(first, 6)} Hz)`;
}

/** `; frequencies 209.73, 1299.4 Hz` / `; buckling factors 3.2 (x applied load)` for a modal / buckling summary, else ''. */
export function eigenSummaryText(summary: ResultsSummary): string {
  const list = (values: readonly number[]): string => values.map((value) => significantNumber(value, 6)).join(', ');
  if (summary.frequenciesHz !== undefined)
    return `; ${summary.frequenciesHz.length} natural frequencies${rigidNote(summary.frequenciesHz)}: ${list(summary.frequenciesHz)} Hz`;
  if (summary.bucklingFactors !== undefined)
    return `; ${summary.bucklingFactors.length} buckling factor(s) (multiples of the applied load): ${list(summary.bucklingFactors)}`;
  return '';
}

/** Column `index` of the rows of the `.dat` table whose title starts with `title`, in mode order. */
function eigenColumn(results: FeResultsArtifact, title: string, index: number): number[] {
  const table = results.dat?.tables.find((candidate) => candidate.title.startsWith(title));
  return (table?.rows ?? []).map((row) => row[index] ?? Number.NaN).filter(Number.isFinite);
}

/**
 * Summary of a results artifact. Static and thermo_static: per load case (CalculiX step n = load case n, `loadCasesOf` order) the maximum
 * von Mises stress and the maximum displacement magnitude, each with its node position (analysis units) and, for stress, the owning
 * entity; a load case whose step lacks DISP or STRESS is omitted. modal: `frequenciesHz` (ascending); buckling: `bucklingFactors` (multiples
 * of the applied reference load); both without load cases. heat_*: `thermal` from the thermal lane, no load cases. nonlinear_static: one load case per analysis step (its last stored increment) and `nonlinear`.
 * @invariant deterministic and pure; an unknown analysis gives no load cases
 */
export function resultsSummary(
  doc: CadDocument,
  analysisId: string,
  mesh: FeMeshArtifact,
  results: FeResultsArtifact,
  resultsHash: string,
): ResultsSummary {
  const base = {
    resultsHash,
    inputHash: results.inputHash,
    solver: results.solver,
    solverVersion: results.solverVersion,
    units: mesh.unitSystem,
  };
  const analysis = caseOf(doc, analysisId);
  if (analysis === undefined) return { ...base, loadCases: [] };
  if (analysis.type === 'heat_steady' || analysis.type === 'heat_transient')
    return { ...base, loadCases: [], thermal: thermalResultsSummary(doc, analysisId, mesh, results) };
  if (analysis.type === 'nonlinear_static') return { ...base, ...nonlinearSummary(analysis, mesh, results) };
  if (analysis.type === 'creep')
    return { ...base, ...creepSummary(analysis, mesh, results, toMetres(doc, 1) / analysisLengthMetres(analysis.unitSystem)) };
  if (analysis.type === 'am_build_distortion')
    return amSummary(base, analysis, mesh, results, toMetres(doc, 1) / analysisLengthMetres(analysis.unitSystem));
  if (analysis.type === 'modal') return { ...base, loadCases: [], frequenciesHz: eigenColumn(results, 'eigenvalues', 3) };
  if (isDynamicType(analysis.type))
    return {
      ...base,
      loadCases: [],
      frequenciesHz: eigenColumn(results, 'eigenvalues', 3),
      dynamics: dynamicResultsSummary(doc, analysis, mesh, results),
    };
  if (analysis.type === 'buckling') return { ...base, loadCases: [], bucklingFactors: eigenColumn(results, 'buckling factors', 1) };
  const transient = transientResults(analysis, mesh, results);
  if (transient !== undefined) return { ...base, loadCases: transient.loadCases, thermomechTransient: transient.summary };
  const coordinates = nodeCoordinates(mesh);
  const entities = nodeEntities(mesh);
  const at = (node: number): Vec3 => coordinates.get(node) ?? [0, 0, 0];
  const loadCases: ResultsSummary['loadCases'][number][] = [];
  loadCasesOf(analysis).forEach(({ name, category }, index) => {
    const step = stepOfLoadCase(results, index);
    // Shells: the fibre stresses (top / bottom surface) bound the membrane value of STRESS.
    const stress = [step?.fields.STRESS, step?.fields.STRESS_TOP, step?.fields.STRESS_BOT]
      .map((field) => maxOverNodes(field, vonMises))
      .reduce<
        ReturnType<typeof maxOverNodes>
      >((best, candidate) => (candidate !== null && (best === null || candidate.value > best.value) ? candidate : best), null);
    const displacement = maxOverNodes(step?.fields.DISP, magnitude);
    if (stress === null || displacement === null) return;
    loadCases.push({
      name,
      category,
      maxVonMises: { value: stress.value, at: at(stress.node), entityId: entities.get(stress.node) ?? '' },
      maxDisplacement: { value: displacement.value, at: at(displacement.node) },
    });
  });
  return { ...base, loadCases };
}
