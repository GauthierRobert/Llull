// Properties of several objects at once: what they are, their size and weight together, and a material for all of them.

import React, { useMemo } from 'react';
import { entityBoundsInDoc, mergeBounds } from '@core/geometry/bounds';
import { is2D } from '@core/model/types';
import { sizeLabel } from '@ui/panels/entityFocus';
import { useStore } from '@ui/store';
import { CommonMaterials } from '@ui/panels/materials/CommonMaterials';
import { formatMass, totalMassG } from '@ui/panels/materials/materialUsage';
import { KpiStrip, PanelSection, type Kpi } from '@ui/panels/PanelParts';

/** Beyond this many objects their common size and mass are not measured on every click. */
const MEASURED_LIMIT = 200;

export function SelectionSummary({ note }: { note: string | null }): React.ReactElement {
  const selection = useStore((s) => s.document.selection);
  const entities = useStore((s) => s.document.entities);
  const units = useStore((s) => s.document.units);
  const materials = useStore((s) => s.document.materials);
  const { kpis, solids } = useMemo(() => {
    const doc = { ...useStore.getState().document, entities, units, materials };
    const picked = selection.flatMap((id) => entities[id] ?? []);
    const solidIds = picked.filter((entity) => !is2D(entity)).map((entity) => entity.id);
    const items: Kpi[] = [{ key: 'count', label: 'Selected', value: String(selection.length) }];
    const [first, ...rest] = picked.length <= MEASURED_LIMIT ? picked : [];
    if (first !== undefined) {
      const bounds = rest.reduce((all, entity) => mergeBounds(all, entityBoundsInDoc(doc, entity)), entityBoundsInDoc(doc, first));
      items.push({ key: 'overall', label: 'Together', value: sizeLabel(bounds, units) });
      const massG = solidIds.length === 0 ? null : totalMassG(doc, solidIds);
      if (massG !== null) items.push({ key: 'mass', label: 'Mass', value: formatMass(massG) });
    }
    return { kpis: items, solids: solidIds.length };
  }, [selection, entities, units, materials]);

  return (
    <>
      <KpiStrip label="Selection headline" items={kpis} />
      {note !== null && <p className="panel__lead">{note}</p>}
      {solids > 0 && (
        <PanelSection title="Material for all" collapsible testId="selection-material">
          <CommonMaterials />
        </PanelSection>
      )}
    </>
  );
}
