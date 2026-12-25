// The material step of a study of a part: everyday materials with one click (nominal values), plus the document's own materials that
// carry the property the study needs. Assigns through one `build_project`.

import React from 'react';
import type { AnalysisCase } from '@core/model/analysis';
import { MaterialChip } from '@ui/panels/materials/MaterialChip';
import { useLayoutStore, useStore } from '@ui/store';
import { STUDY_MATERIALS, hasProperty, materialActions, type CommandAction } from './studyMaterials';
import { neededProperty } from './partStudy';

export function StudyMaterialPicker({ study, entityIds }: { study: AnalysisCase; entityIds: readonly string[] }): React.ReactElement {
  const materials = useStore((s) => s.document.materials);
  const property = neededProperty(study.type);
  const presetIds = new Set(STUDY_MATERIALS.map((material) => material.id));
  const own = Object.values(materials).filter(
    (material) => !presetIds.has(material.name) && hasProperty({ materials }, material.name, property),
  );
  const apply = (label: string, actions: CommandAction[]): void =>
    useStore.getState().dispatch('build_project', { title: `Material: ${label}`, actions });

  return (
    <div className="study-materials" role="group" aria-label="Material" data-testid="study-materials">
      {own.map((material) => (
        <MaterialChip
          key={material.name}
          color={material.color}
          label={material.name}
          onPick={() =>
            apply(material.name, [{ command: 'assign_material', params: { materialName: material.name, entityIds: [...entityIds] } }])
          }
        />
      ))}
      {STUDY_MATERIALS.map((material) => (
        <MaterialChip
          key={material.id}
          color={material.color}
          label={material.label}
          onPick={() => apply(material.label, materialActions({ materials }, material, entityIds))}
        />
      ))}
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => useLayoutStore.getState().openPanel('materials')}>
        Another material…
      </button>
      <p className="analysis__hint">Nominal handbook values: good for a first answer, not for a final check.</p>
    </div>
  );
}
