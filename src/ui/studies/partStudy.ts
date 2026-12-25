// The finite-element studies of one part (strength, vibration, buckling, heat): which solids can be studied, a mesh size that suits
// them, and the single `build_project` that sets a study up. Pure.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { AnalysisCase, AnalysisType } from '@core/model/analysis';
import { type CadDocument, type EntityId, is3D } from '@core/model/types';
import { hasProperty, type CommandAction, type NeededProperty } from './studyMaterials';

export type PartStudyType = AnalysisType;

const STUDY_NAME: Readonly<Record<PartStudyType, string>> = {
  static: 'strength',
  modal: 'vibration',
  buckling: 'buckling',
  heat_steady: 'heat',
  heat_transient: 'heating up',
  thermo_static: 'hot or cold',
  coupled_temperature_displacement: 'heat and stress',
  nonlinear_static: 'permanent bending',
  creep: 'sagging over time',
  frequency_response: 'shaking base',
  random_response: 'random vibration',
  explicit_dynamics: 'drop',
  am_build_distortion: 'printing',
};

/** The material value a run cannot do without: stiffness, or conductivity for heat. */
export const neededProperty = (type: AnalysisType): NeededProperty => (type === 'heat_steady' || type === 'heat_transient' ? 'k' : 'E');

/** Parts of the study whose material is missing or lacks that value. Composite shells take their laminate instead. */
export function partsWithoutMaterial(doc: CadDocument, study: AnalysisCase): EntityId[] {
  const property = neededProperty(study.type);
  return Object.entries(study.parts).flatMap(([id, part]) => {
    if (part.kind === 'shell' && part.laminate !== undefined) return [];
    return hasProperty(doc, doc.entities[id]?.materialId, property) ? [] : [id];
  });
}

const isSolid = (doc: CadDocument, id: EntityId): boolean => {
  const entity = doc.entities[id];
  return entity !== undefined && is3D(entity) && entity.kind !== 'instance';
};

export const studySolids = (doc: CadDocument): EntityId[] => doc.order.filter((id) => isSolid(doc, id));

/** The solids a study starts on without asking: the selected ones, or the only one of the model. Empty = ask. */
export function obviousParts(doc: CadDocument): EntityId[] {
  const selected = doc.selection.filter((id) => isSolid(doc, id));
  if (selected.length > 0) return selected;
  const all = studySolids(doc);
  return all.length === 1 ? all : [];
}

/** Bending needs two quadratic elements through a wall (`check_analysis` FEA_MESH_INADEQUATE); the mesher grades around the size, so aim above. */
const LAYERS_THROUGH_WALL = 2.5;

const twoDigits = (value: number): number => Number(value.toPrecision(2));

/** Element size: about 1/20 of the part, finer when the part is thin, never so fine that a first run takes minutes. */
function suggestedMeshSize(doc: CadDocument, entityIds: readonly EntityId[]): number | null {
  let largest = 0;
  let thinnest = Infinity;
  for (const id of entityIds) {
    const entity = doc.entities[id];
    if (entity === undefined) continue;
    const { min, max } = entityBoundsInDoc(doc, entity);
    const sides = [max[0] - min[0], max[1] - min[1], max[2] - min[2]].filter((side) => side > 0);
    if (sides.length === 0) continue;
    largest = Math.max(largest, Math.hypot(...sides));
    thinnest = Math.min(thinnest, ...sides);
  }
  if (largest === 0) return null;
  return twoDigits(Math.max(largest / 60, Math.min(largest / 20, thinnest / LAYERS_THROUGH_WALL)));
}

/** "Bracket: strength". */
export function partStudyName(doc: CadDocument, type: PartStudyType, entityIds: readonly EntityId[]): string {
  const first = entityIds[0];
  const partName =
    entityIds.length > 1 ? `${entityIds.length} parts` : ((first === undefined ? undefined : doc.entities[first]?.name) ?? 'Part');
  return `${partName}: ${STUDY_NAME[type]}`;
}

/** Creates the case, adds the parts and sets the mesh size: one undo step. */
export function partStudyActions(
  doc: CadDocument,
  type: PartStudyType,
  entityIds: readonly EntityId[],
  params: Record<string, unknown> = {},
): CommandAction[] {
  const size = suggestedMeshSize(doc, entityIds);
  return [
    { command: 'create_analysis', as: 'study', params: { name: partStudyName(doc, type, entityIds), analysisType: type, ...params } },
    ...entityIds.map((entityId) => ({ command: 'set_part_idealization', params: { analysisId: '$study', entityId } })),
    ...(size === null ? [] : [{ command: 'set_mesh_controls', params: { analysisId: '$study', order: 2, globalSize: size } }]),
  ];
}
