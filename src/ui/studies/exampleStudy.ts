// The "Bracket strength test" start: a wall bracket with its material, its support and its load already set, so the first thing a
// newcomer has to do is press Run. One `build_project` = one Undo.

import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { useLayoutStore, useStore, useToolStore } from '@ui/store';
import { AUTO_FRAME_PADDING } from '@ui/actions/viewActions';
import type { PickedFace } from './pickedConditions';
import { materialActions, STUDY_MATERIALS, type CommandAction } from './studyMaterials';

/** Side view (x out from the wall, y up), mm: a wall plate carrying a braced arm. */
const PROFILE: readonly (readonly [number, number])[] = [
  [0, 0],
  [8, 0],
  [60, 72],
  [100, 72],
  [100, 80],
  [0, 80],
];
const WIDTH = 40;
/** On the wall side, and on top of the arm. */
const WALL_POINT: PickedFace['point'] = [0, 0, 40];
const ARM_POINT: PickedFace['point'] = [50, 0, 80];
const FORCE_N = 5000;
/** Two elements and more through the 8 mm arm. */
const MESH_SIZE = 3;

export function exampleStudyActions(doc: Parameters<typeof materialActions>[0]): CommandAction[] {
  const aluminium = STUDY_MATERIALS.find((material) => material.id === 'aluminium_6061_t6');
  const target = (point: PickedFace['point']): object => ({ entityId: '$bracket', facesNear: [point] });
  return [
    {
      command: 'extrude_profile',
      as: 'bracket',
      // Drawn standing up: the profile plane is XZ and the width runs across Y, centred on the origin.
      params: { profile: PROFILE, depth: WIDTH, position: [0, WIDTH / 2, 0], rotation: [Math.PI / 2, 0, 0] },
    },
    { command: 'set_entity_name', params: { id: '$bracket', name: 'Wall bracket' } },
    ...(aluminium === undefined ? [] : materialActions(doc, aluminium, ['$bracket'])),
    { command: 'create_analysis', as: 'study', params: { name: 'Wall bracket: strength', analysisType: 'static' } },
    { command: 'set_part_idealization', params: { analysisId: '$study', entityId: '$bracket' } },
    { command: 'set_mesh_controls', params: { analysisId: '$study', order: 2, globalSize: MESH_SIZE } },
    {
      command: 'add_fea_constraint',
      params: { analysisId: '$study', name: 'Held by the wall', kind: 'fixed', target: target(WALL_POINT) },
    },
    {
      command: 'add_fea_load',
      params: { analysisId: '$study', name: 'Weight on the arm', kind: 'force', vector: [0, 0, -FORCE_N], target: target(ARM_POINT) },
    },
    // Framed by the plan itself: the app only frames a first model by itself while no backend holds the camera (useAutoFrame).
    { command: 'fit_view', params: { direction: 'iso', padding: AUTO_FRAME_PADDING } },
  ];
}

export function startExampleStudy(): void {
  const { document, dispatch, clearSelection } = useStore.getState();
  useAnalysisViewStore.getState().openNewest(document.analysis?.caseOrder ?? []);
  dispatch('build_project', { title: 'Example: wall bracket strength study', actions: exampleStudyActions(document) });
  clearSelection();
  useToolStore.getState().setViewMode('3d');
  useLayoutStore.getState().openPanel('analysis');
}
