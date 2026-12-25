// Starts or reopens a study from anywhere (Studies panel, command bar, selection bar): opens its panel, and for a study of a part also
// creates the case around the chosen solid. One `build_project`, so one Undo removes it.

import type { AnalysisCase } from '@core/model/analysis';
import type { EntityId } from '@core/model/types';
import { AUTO_FRAME_PADDING } from '@ui/actions/viewActions';
import { useAnalysisViewStore } from '@ui/panels/analysis/analysisViewStore';
import { useLayoutStore, usePaletteStore, useStore, useToolStore } from '@ui/store';
import { useFlowViewStore } from '@ui/store/flowViewStore';
import { useStudyPickStore } from '@ui/store/studyPickStore';
import { useStudyRequestStore } from '@ui/store/studyRequestStore';
import { obviousParts, partStudyActions, partStudyName, type PartStudyType } from './partStudy';
import { draftOf } from './editCondition';
import type { PickPurpose } from './pickedConditions';
import type { CommandAction } from './studyMaterials';
import type { StudyTemplate } from './studyCatalog';
import type { StudyRow } from './studyList';

/** Creates a finite-element study of the solids and opens it on its next step. */
export function startPartStudy(
  type: PartStudyType,
  entityIds: readonly EntityId[],
  extra: { readonly params?: Record<string, unknown>; readonly actions?: readonly CommandAction[] } = {},
): void {
  const { document, dispatch, clearSelection } = useStore.getState();
  useStudyRequestStore.getState().ask(null);
  useAnalysisViewStore.getState().openNewest(document.analysis?.caseOrder ?? []);
  dispatch('build_project', {
    title: `New study: ${partStudyName(document, type, entityIds)}`,
    actions: [
      ...partStudyActions(document, type, entityIds, extra.params),
      ...(extra.actions ?? []),
      { command: 'fit_view', params: { direction: 'current', padding: AUTO_FRAME_PADDING } },
    ],
  });
  // The model is now what is studied, not what is edited: no gizmo or edit bar over it.
  clearSelection();
  useToolStore.getState().setViewMode('3d');
  useLayoutStore.getState().openPanel('analysis');
}

export function startStudy({ panel, start }: Pick<StudyTemplate, 'panel' | 'start'>): void {
  useStudyPickStore.getState().stop();
  if (start.kind === 'part') {
    const parts = obviousParts(useStore.getState().document);
    if (parts.length > 0) startPartStudy(start.type, parts);
    else {
      useStudyRequestStore.getState().ask(start.type);
      useLayoutStore.getState().openPanel('studies');
    }
    return;
  }
  // These panels work on the selection: with one solid in the model there is nothing to ask.
  if (start.kind === 'panel' && start.body === true) {
    const { document, select } = useStore.getState();
    if (document.selection.length === 0) select(obviousParts(document));
  }
  useStudyRequestStore.getState().showSpecific(start.kind === 'specific');
  useLayoutStore.getState().openPanel(panel);
}

/** Turns clicks on the study's parts into a support, a load or a thermal condition (pick bar + 3D pick layer). */
export function startFacePicking(study: AnalysisCase, purpose: PickPurpose): void {
  useStore.getState().clearSelection();
  useToolStore.getState().setViewMode('3d');
  useStudyPickStore.getState().start({ analysisId: study.id, purpose, partIds: Object.keys(study.parts) });
}

const EDIT_FORM: Readonly<Record<PickPurpose, { command: string; key: string }>> = {
  support: { command: 'update_fea_constraint', key: 'constraintId' },
  load: { command: 'update_fea_load', key: 'loadId' },
  thermal: { command: 'update_thermal_bc', key: 'bcId' },
};

/** Changes a condition of the study in the pick bar, or in its form when the bar cannot express it. */
export function editCondition(study: AnalysisCase, purpose: PickPurpose, id: string): void {
  const draft = draftOf(study, purpose, id);
  if (draft === null) {
    const { command, key } = EDIT_FORM[purpose];
    usePaletteStore.getState().openCommand(command, { analysisId: study.id, [key]: id });
    return;
  }
  useStore.getState().clearSelection();
  useToolStore.getState().setViewMode('3d');
  useStudyPickStore.getState().start({ analysisId: study.id, purpose, partIds: Object.keys(study.parts), editing: { id, draft } });
}

export function openStudyRow({ id, panel }: Pick<StudyRow, 'id' | 'panel'>): void {
  if (id !== null && panel === 'analysis') useAnalysisViewStore.getState().setActive(id);
  if (id !== null && panel === 'flow') useFlowViewStore.getState().setCase(id);
  useLayoutStore.getState().openPanel(panel);
}
