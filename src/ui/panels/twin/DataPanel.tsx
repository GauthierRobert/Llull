// Data panel (RV-M7 digital twin): sources, tag bindings, live colour map with legend, live / replay time. Presentation + param
// gathering only; every change is one command through `dispatch`, the colours themselves are painted by the viewport.

import React from 'react';
import { classNames } from '@ui/classNames';
import { PanelHeader } from '@ui/panels/PanelParts';
import { BindingsSection } from './BindingsSection';
import { ColourMapSection } from './ColourMapSection';
import { ReplaySection } from './ReplaySection';
import { SourcesSection } from './SourcesSection';

export function DataPanel({ className }: { className?: string }): React.ReactElement {
  return (
    <aside className={classNames('panel twin-panel', className)} aria-label="Data">
      <PanelHeader title="Data" />
      <SourcesSection />
      <BindingsSection />
      <ColourMapSection />
      <ReplaySection />
    </aside>
  );
}
