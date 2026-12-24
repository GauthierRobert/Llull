// Mounts the open panel under its name and purpose (PanelHeader reads them).

import React, { Suspense } from 'react';
import { PanelIdentityContext } from '@ui/kit/panelIdentity';
import { PANEL_ELEMENTS } from './panelComponents';
import { panelSpec } from './panelRegistry';
import type { PanelId } from '@ui/viewModel/workspacePanels';

export function PanelHost({ panel }: { panel: PanelId }): React.ReactElement {
  return (
    <PanelIdentityContext value={panelSpec(panel)}>
      <Suspense key={panel} fallback={<div className="panel-loading" role="status" aria-label="Loading the panel" />}>
        {PANEL_ELEMENTS[panel]}
      </Suspense>
    </PanelIdentityContext>
  );
}
