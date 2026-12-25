// Everyday materials as chips: one click defines the material in the document and gives it to the selected parts.

import React from 'react';
import { selectedEntityIds } from '@core/model/instanceArray';
import { useStore } from '@ui/store';
import { STUDY_MATERIALS, materialActions } from '@ui/studies/studyMaterials';
import { MaterialChip } from './MaterialChip';

export function CommonMaterials(): React.ReactElement {
  const selectedCount = useStore((s) => s.document.selection.length);
  const pick = (material: (typeof STUDY_MATERIALS)[number]): void => {
    const { document, dispatch } = useStore.getState();
    const actions = materialActions(document, material, selectedEntityIds(document.selection, document.entities));
    if (actions.length > 0) dispatch('build_project', { title: `Material: ${material.label}`, actions });
  };
  return (
    <div className="panel__form">
      <p className="study-note">
        {selectedCount === 0
          ? 'Click to add it to the model. Select parts first to assign it directly.'
          : `Click to give it to the ${selectedCount} selected.`}
      </p>
      <div className="study-materials" role="group" aria-label="Common materials">
        {STUDY_MATERIALS.map((material) => (
          <MaterialChip key={material.id} color={material.color} label={material.label} onPick={() => pick(material)} />
        ))}
      </div>
    </div>
  );
}
