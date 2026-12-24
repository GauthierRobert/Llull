// AEC/BIM workspace in workflow order, one view at a time: Model (starters or view actions, levels, element tools + the active
// level's elements, equipment), Check (structural, clashes), Quantities (take-off and cost), Deliver (title block, drawings, exports).
// Inactive views stay mounted (hidden) so their forms and reports survive a tab switch; the last command's summary shows above every view.

import React from 'react';
import { classNames } from '@ui/classNames';
import { useStore, useViewportStore } from '@ui/store';
import { PanelEmpty, PanelHeader, PanelTabs, StatusLine, type PanelTab } from '@ui/kit/PanelParts';
import { useBuildingViewStore, type BuildingView } from './buildingViewStore';
import { ProjectSection } from './ProjectSection';
import { LevelsSection } from './LevelsSection';
import { ElementToolsSection } from './ElementToolsSection';
import { ElementListSection } from './ElementListSection';
import { EquipmentSection } from './EquipmentSection';
import { QuantitiesSection } from './QuantitiesSection';
import { BuildingExportsSection } from './BuildingExportsSection';
import { ClashSection } from './ClashSection';
import { StructuralSection } from './StructuralSection';
import { CLADDING_LAYER_NAME } from '@ui/viewModel/building/claddingLayer';

/** AEC plugin cladding layer (domain-aec entities.ts). */

function StarterTemplates(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  return (
    <div className="building-actions" aria-label="Starter buildings">
      <span className="building-actions__label">Start from a template:</span>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        title="Two-storey house: levels, walls, doors, windows, slabs, roof"
        onClick={() => dispatch('add_building_template', { template: 'house' })}
      >
        Starter house
      </button>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        title="Office building: grid, columns, slabs, core"
        onClick={() => dispatch('add_building_template', { template: 'office' })}
      >
        Starter office
      </button>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        title="Steel portal-frame hall 24 × 48 m: frames, purlins, bracing, footings, cladding"
        onClick={() => dispatch('add_portal_frame_building', {})}
      >
        Steel hall
      </button>
    </div>
  );
}

/** Frame the building, and peel the cladding off to see the structure. */
function BuildingViewActions(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const claddingLayerId = useStore((s) => Object.values(s.document.layers).find((layer) => layer.name === CLADDING_LAYER_NAME)?.id);
  const claddingHidden = useViewportStore((s) => claddingLayerId !== undefined && s.hiddenLayerIds.has(claddingLayerId));
  const toggleLayerVisibility = useViewportStore((s) => s.toggleLayerVisibility);
  return (
    <div className="building-actions" aria-label="Building view">
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => dispatch('fit_view', { direction: 'iso' })}>
        Zoom to building
      </button>
      {claddingLayerId !== undefined && (
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          aria-pressed={claddingHidden}
          title="Show or hide the wall and roof cladding in the viewport (view only, the model is not changed)"
          onClick={() => toggleLayerVisibility(claddingLayerId)}
        >
          {claddingHidden ? 'Show cladding' : 'Hide cladding (see the frame)'}
        </button>
      )}
    </div>
  );
}

const viewProps = (
  id: BuildingView,
  active: BuildingView,
): { id: string; role: 'tabpanel'; 'aria-labelledby': string; hidden: boolean } => ({
  id: `building-panel-${id}`,
  role: 'tabpanel',
  'aria-labelledby': `building-tab-${id}`,
  hidden: id !== active,
});

export function BuildingPanel({ className }: { className?: string }): React.ReactElement {
  const hasBuilding = useStore((s) => s.document.building !== undefined);
  const elementCount = useStore((s) => s.document.building?.elementOrder.length ?? 0);
  const lastSummary = useStore((s) => s.lastSummary);
  const view = useBuildingViewStore((s) => s.view);
  const setView = useBuildingViewStore((s) => s.setView);
  const tabs: PanelTab<BuildingView>[] = [
    { id: 'model', label: 'Model', ...(elementCount > 0 ? { badge: String(elementCount) } : {}) },
    { id: 'check', label: 'Check' },
    { id: 'quantities', label: 'Quantities' },
    { id: 'deliver', label: 'Deliver' },
  ];
  return (
    <div className={classNames('panel building-panel', className)} data-testid="building-panel">
      <PanelHeader title="Building" count={elementCount} countLabel={`${elementCount} building elements`} />
      {!hasBuilding && (
        <PanelEmpty
          icon="building"
          message="No building yet"
          hint="Start from a template below, or build it step by step: model (levels, grid, members), check, quantities, deliver drawings."
          compact
        />
      )}
      <PanelTabs label="Building views" idBase="building" tabs={tabs} active={view} onSelect={setView} />
      <StatusLine text={lastSummary ?? ''} testId="building-last-summary" />
      <div {...viewProps('model', view)}>
        {elementCount > 0 ? <BuildingViewActions /> : <StarterTemplates />}
        <LevelsSection />
        <ElementToolsSection />
        <ElementListSection />
        <EquipmentSection />
      </div>
      <div {...viewProps('check', view)}>
        <StructuralSection />
        <ClashSection />
      </div>
      <div {...viewProps('quantities', view)}>
        <QuantitiesSection />
      </div>
      <div {...viewProps('deliver', view)}>
        <ProjectSection />
        <BuildingExportsSection />
      </div>
    </div>
  );
}
