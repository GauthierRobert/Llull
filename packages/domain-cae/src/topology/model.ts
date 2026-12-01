/** Access to and validation of the topology studies stored on analysis cases (`AnalysisCase.topology`, plugin `topology`). */

import type { AnalysisCase } from '@core/model/analysis';
import type { TopologyDiscretization, TopologyStudy } from '@core/model/topology';
import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { analysisOf, caseOf, withCase } from '../shared/access';
import { appendAll } from '@lib/appendAll';

/** A study that optimises the 05 tetrahedral mesh `discretization.meshHash` (UNSTRUCTURED_SPEC). */
export type MeshStudy = TopologyStudy & { readonly discretization: Extract<TopologyDiscretization, { readonly kind: 'mesh' }> };

export const isMeshStudy = (study: TopologyStudy): study is MeshStudy => study.discretization?.kind === 'mesh';

/** Grid spacing of a voxel study, document units (0 for a mesh study: it has none). */
export const voxelOf = (study: Pick<TopologyStudy, 'voxel' | 'discretization'>): number =>
  study.voxel ?? (study.discretization?.kind === 'voxel' ? study.discretization.voxel : 0);

/** Studies of `analysisCase` in creation order. */
export function studiesOf(analysisCase: AnalysisCase): TopologyStudy[] {
  return (analysisCase.topologyOrder ?? []).flatMap((id) => {
    const study = analysisCase.topology !== undefined && Object.hasOwn(analysisCase.topology, id) ? analysisCase.topology[id] : undefined;
    return study === undefined ? [] : [study];
  });
}

/** The study `studyId` with the analysis case that holds it, or undefined (ids are unique across cases). */
export function findStudy(
  doc: CadDocument,
  studyId: string,
): { readonly study: TopologyStudy; readonly analysisCase: AnalysisCase } | undefined {
  for (const caseId of analysisOf(doc).caseOrder) {
    const analysisCase = caseOf(doc, caseId);
    const study =
      analysisCase?.topology !== undefined && Object.hasOwn(analysisCase.topology, studyId) ? analysisCase.topology[studyId] : undefined;
    if (analysisCase !== undefined && study !== undefined) return { study, analysisCase };
  }
  return undefined;
}

/** `doc` with `study` added (appended to the order) or replaced in place on its analysis case. */
export function withStudy(doc: CadDocument, study: TopologyStudy): CadDocument {
  const analysisCase = caseOf(doc, study.analysisId);
  if (analysisCase === undefined) return doc;
  const order = analysisCase.topologyOrder ?? [];
  return withCase(doc, {
    ...analysisCase,
    topology: { ...analysisCase.topology, [study.id]: study },
    topologyOrder: order.includes(study.id) ? order : [...order, study.id],
  });
}

/** `doc` without the study (its derived entity is NOT touched: see `delete_topology_study`). */
export function withoutStudy(doc: CadDocument, study: TopologyStudy): CadDocument {
  const analysisCase = caseOf(doc, study.analysisId);
  if (analysisCase === undefined || analysisCase.topology === undefined) return doc;
  const { [study.id]: removed, ...rest } = analysisCase.topology;
  void removed;
  return withCase(doc, {
    ...analysisCase,
    topology: rest,
    topologyOrder: (analysisCase.topologyOrder ?? []).filter((id) => id !== study.id),
  });
}

const isNamed = (value: unknown): boolean =>
  isRecord(value) && typeof value['value'] === 'number' && Number.isFinite(value['value']) && typeof value['source'] === 'string';

const SETTING_KEYS = ['penal', 'eminRatio', 'move', 'changeTol', 'maxIterations', 'threshold', 'greyLimit'];

const isVec3 = (value: unknown): boolean =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

/** A target: an entity id and non-empty lists of finite [x, y, z] points for the selectors it has (at least one selector). */
const validTarget = (value: unknown): boolean => {
  if (!isRecord(value) || typeof value['entityId'] !== 'string') return false;
  const lists = ['facesNear', 'edgesNear', 'pointsNear'].map((key) => value[key]).filter((list) => list !== undefined);
  return lists.length > 0 && lists.every((list) => Array.isArray(list) && list.length > 0 && list.every(isVec3));
};

/** A keep-in / keep-out region: a box of two finite points, an entity id, or a target with an optional integer depth >= 1. */
const validRegion = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (value['kind'] === 'box') return isVec3(value['min']) && isVec3(value['max']);
  if (value['kind'] === 'entity') return typeof value['entityId'] === 'string';
  const depth = value['depthVoxels'];
  return (
    value['kind'] === 'target' && validTarget(value['target']) && (depth === undefined || (Number.isInteger(depth) && Number(depth) >= 1))
  );
};

const validDisplacement = (value: unknown, domain: unknown): boolean =>
  isRecord(value) &&
  typeof value['label'] === 'string' &&
  value['label'] !== '' &&
  ['ux', 'uy', 'uz'].includes(String(value['component'])) &&
  typeof value['maxDisplacement'] === 'number' &&
  value['maxDisplacement'] > 0 &&
  Number.isFinite(value['maxDisplacement']) &&
  validTarget(value['target']) &&
  Array.isArray(domain) &&
  domain.includes((value['target'] as Record<string, unknown>)['entityId']) &&
  (value['loadCase'] === undefined || typeof value['loadCase'] === 'string');

/** The optional `displacementConstraints` of a min_volume objective (studies written before them have none): shape, positive limits, unique labels, targets in the domain. */
const displacementErrors = (objective: unknown, domain: unknown): boolean => {
  if (!isRecord(objective) || objective['displacementConstraints'] === undefined) return true;
  const rows = objective['displacementConstraints'];
  if (objective['kind'] !== 'min_volume' || !Array.isArray(rows) || !rows.every((row) => validDisplacement(row, domain))) return false;
  return new Set(rows.map((row) => (row as Record<string, unknown>)['label'])).size === rows.length;
};

/** Exactly one discretization form (UNSTRUCTURED_SPEC §3): `voxel` alone, or `discretization` (mesh, or voxel) with no top-level `voxel`; null when valid. */
function discretizationError(study: Record<string, unknown>): string | null {
  const { voxel, discretization } = study;
  const positive = (value: unknown): boolean => typeof value === 'number' && value > 0 && Number.isFinite(value);
  if (discretization === undefined) return positive(voxel) ? null : 'voxel must be > 0';
  if (voxel !== undefined) return 'give either voxel or discretization, not both';
  if (!isRecord(discretization)) return 'discretization is malformed';
  if (discretization['kind'] === 'voxel') return positive(discretization['voxel']) ? null : 'discretization.voxel must be > 0';
  const depth = discretization['depthLayers'];
  if (discretization['kind'] !== 'mesh' || typeof discretization['meshHash'] !== 'string' || discretization['meshHash'] === '')
    return 'discretization must be { kind: "voxel", voxel } or { kind: "mesh", meshHash, depthLayers }';
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 1) return 'discretization.depthLayers must be an integer >= 1';
  if (study['dimension'] !== 3 || study['plane'] !== undefined) return 'a mesh study is 3D';
  return null;
}

/** A recorded result's `grid` is the mesh variant exactly on a mesh study (a result recorded `verified: false` keeps whatever the host claimed). */
function resultGridError(study: Record<string, unknown>): string | null {
  const result = study['result'];
  if (!isRecord(result) || result['verified'] === false) return null;
  const grid = result['grid'];
  const meshGrid = isRecord(grid) && grid['kind'] === 'mesh';
  const mesh = isRecord(study['discretization']) && study['discretization']['kind'] === 'mesh';
  return meshGrid === mesh ? null : 'result.grid does not match the discretization of the study';
}

/** `manufacturing`: a list of symmetry planes, an optional extrusion axis and an optional positive minimum member size. */
function manufacturingError(value: unknown): string | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value['symmetry']) ||
    !value['symmetry'].every((plane) => ['XY', 'XZ', 'YZ'].includes(String(plane)))
  )
    return 'manufacturing.symmetry must be a list of XY / XZ / YZ';
  const extrusion = value['extrusion'];
  if (extrusion !== undefined && !(isRecord(extrusion) && ['x', 'y', 'z'].includes(String(extrusion['axis']))))
    return 'manufacturing.extrusion.axis must be x, y or z';
  const size = value['minMemberSize'];
  return size === undefined || (typeof size === 'number' && size > 0 && Number.isFinite(size))
    ? null
    : 'manufacturing.minMemberSize must be > 0';
}

/** `settings.solver`: absent, `multigrid` or `jacobi`, and only on a mesh study; null when valid. */
function solverError(study: Record<string, unknown>, settings: unknown): string | null {
  const solver = isRecord(settings) ? settings['solver'] : undefined;
  if (solver === undefined) return null;
  if (solver !== 'multigrid' && solver !== 'jacobi') return 'settings.solver must be multigrid or jacobi';
  const mesh = isRecord(study['discretization']) && study['discretization']['kind'] === 'mesh';
  return mesh ? null : 'settings.solver is a mesh-study setting';
}

/** `settings.amgPrecision`: absent, `f64` or `mixed`, and only on a mesh study; null when valid. */
function amgPrecisionError(study: Record<string, unknown>, settings: unknown): string | null {
  const precision = isRecord(settings) ? settings['amgPrecision'] : undefined;
  if (precision === undefined) return null;
  if (precision !== 'f64' && precision !== 'mixed') return 'settings.amgPrecision must be f64 or mixed';
  const mesh = isRecord(study['discretization']) && study['discretization']['kind'] === 'mesh';
  return mesh ? null : 'settings.amgPrecision is a mesh-study setting';
}

function studyErrors(where: string, key: string, study: unknown): string[] {
  const bad = (why: string): string[] => [`${where}: ${why}`];
  if (!isRecord(study) || study['id'] !== key || typeof study['name'] !== 'string' || typeof study['analysisId'] !== 'string')
    return bad('malformed study');
  if (study['dimension'] !== 2 && study['dimension'] !== 3) return bad('dimension must be 2 or 3');
  const { designDomain, volumeFraction, settings } = study;
  if (!Array.isArray(designDomain) || !designDomain.every((id) => typeof id === 'string')) return bad('designDomain must be a list of ids');
  const discretization = manufacturingError(study['manufacturing']) ?? discretizationError(study) ?? resultGridError(study);
  if (discretization !== null) return bad(discretization);
  if (typeof volumeFraction !== 'number' || !(volumeFraction > 0 && volumeFraction < 1)) return bad('volumeFraction must be in (0, 1)');
  if (!Array.isArray(study['keepIn']) || !Array.isArray(study['keepOut'])) return bad('keepIn / keepOut must be lists');
  for (const list of ['keepIn', 'keepOut'] as const) {
    const index = (study[list] as unknown[]).findIndex((region) => !validRegion(region));
    if (index >= 0) return bad(`${list}[${index}] is malformed`);
  }
  if (!isRecord(settings) || !SETTING_KEYS.every((name) => isNamed(settings[name]))) return bad('settings are malformed');
  if (!displacementErrors(study['objective'], study['designDomain'])) return bad('objective.displacementConstraints are malformed');
  const solver = solverError(study, settings) ?? amgPrecisionError(study, settings);
  if (solver !== null) return bad(solver);
  const filter = settings['filter'];
  if (!isRecord(filter) || !isNamed(filter['radius']) || (filter['kind'] !== 'sensitivity' && filter['kind'] !== 'density'))
    return bad('settings.filter is malformed');
  return [];
}

/** Value errors of the raw `analysis` slice's topology studies (persistence rejects the file when non-empty). */
export function topologyErrors(raw: Record<string, unknown>): string[] {
  const analysis = raw['analysis'];
  if (!isRecord(analysis) || !isRecord(analysis['cases'])) return [];
  const errors: string[] = [];
  for (const [caseId, analysisCase] of Object.entries(analysis['cases'])) {
    if (!isRecord(analysisCase) || analysisCase['topology'] === undefined) continue;
    const studies = analysisCase['topology'];
    const order = analysisCase['topologyOrder'];
    if (!isRecord(studies) || !Array.isArray(order) || order.some((id) => typeof id !== 'string' || !Object.hasOwn(studies, id)))
      errors.push(`analysis.cases.${caseId}.topology / topologyOrder are malformed`);
    else for (const [id, study] of Object.entries(studies)) appendAll(errors, studyErrors(`topology study '${id}'`, id, study));
  }
  return errors;
}
