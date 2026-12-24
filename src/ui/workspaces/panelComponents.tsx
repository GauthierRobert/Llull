// The component of every browser panel, loaded the first time it opens: the app starts without the code of studies nobody opened.

import React, { lazy } from 'react';
import type { PanelId } from '@ui/viewModel/workspacePanels';

type PanelComponent = React.ComponentType<{ className?: string }>;

function panel(load: () => Promise<PanelComponent>): React.ReactElement {
  const Panel = lazy(async () => ({ default: await load() }));
  return <Panel className="sidebar-panel" />;
}

export const PANEL_ELEMENTS: Readonly<Record<PanelId, React.ReactElement>> = {
  objects: panel(async () => (await import('@ui/panels/ObjectsPanel')).ObjectsPanel),
  parameters: panel(async () => (await import('@ui/panels/ParametersPanel')).ParametersPanel),
  history: panel(async () => (await import('@ui/panels/FeatureHistoryPanel')).FeatureHistoryPanel),
  materials: panel(async () => (await import('@ui/panels/MaterialsPanel')).MaterialsPanel),
  layers: panel(async () => (await import('@ui/panels/LayersPanel')).LayersPanel),
  assembly: panel(async () => (await import('@ui/panels/AssemblyPanel')).AssemblyPanel),
  configurations: panel(async () => (await import('@ui/panels/ConfigurationsPanel')).ConfigurationsPanel),
  studies: panel(async () => (await import('@ui/studies/StudiesPanel')).StudiesPanel),
  analysis: panel(async () => (await import('@ui/panels/analysis/AnalysisPanel')).AnalysisPanel),
  mechanisms: panel(async () => (await import('@ui/panels/MechanismsPanel')).MechanismsPanel),
  fasteners: panel(async () => (await import('@ui/panels/fasteners/FastenersPanel')).FastenersPanel),
  flow: panel(async () => (await import('@ui/panels/flow/FlowPanel')).FlowPanel),
  aero: panel(async () => (await import('@ui/panels/aero/AeroPanel')).AeroPanel),
  flight: panel(async () => (await import('@ui/panels/flight/FlightPanel')).FlightPanel),
  pipestress: panel(async () => (await import('@ui/panels/pipeStress/PipeStressPanel')).PipeStressPanel),
  review: panel(async () => (await import('@ui/panels/review/ReviewPanel')).ReviewPanel),
  building: panel(async () => (await import('@ui/panels/building/BuildingPanel')).BuildingPanel),
  civil: panel(async () => (await import('@ui/panels/civil/CivilPanel')).CivilPanel),
  workspace: panel(async () => (await import('@ui/panels/workspace/WorkspacePanel')).WorkspacePanel),
  scan: panel(async () => (await import('@ui/panels/scan/ScanPanel')).ScanPanel),
  data: panel(async () => (await import('@ui/panels/twin/DataPanel')).DataPanel),
  sheets: panel(async () => (await import('@ui/panels/SheetsPanel')).SheetsPanel),
  pmi: panel(async () => (await import('@ui/panels/pmi/PmiPanel')).PmiPanel),
  manufacturing: panel(async () => (await import('@ui/panels/manufacturing/ManufacturingPanel')).ManufacturingPanel),
};
