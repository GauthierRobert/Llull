// Data panel (RV-M7 digital twin): a set-up strip (sources → bind → colour → time), the live readings behind the colours, then the
// sources, tag bindings, colour map with legend and live / replay time. Presentation + param gathering only; every change is one command
// through `dispatch`, the colours themselves are painted by the viewport.

import React from 'react';
import { classNames } from '@ui/classNames';
import { PanelHeader, StatusChip, WorkflowStrip } from '@ui/panels/PanelParts';
import { useStore } from '@ui/store';
import { BindingsSection } from './BindingsSection';
import { ColourMapSection } from './ColourMapSection';
import { LiveReadingsSection } from './LiveReadingsSection';
import { ReplaySection } from './ReplaySection';
import { SourcesSection } from './SourcesSection';
import { twinWorkflow, type TwinStep } from './twinView';

const STEP_SECTION: Readonly<Record<TwinStep, string>> = {
  sources: 'twin-sources',
  bindings: 'twin-bindings',
  colours: 'twin-colours',
  time: 'twin-replay',
};

function openStep(step: string): void {
  const testId = STEP_SECTION[step as TwinStep];
  const section = globalThis.document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (section === null) return;
  section.querySelector<HTMLButtonElement>('.panel__section-header--button[aria-expanded="false"]')?.click();
  section.scrollIntoView?.({ block: 'start' });
}

export function DataPanel({ className }: { className?: string }): React.ReactElement {
  const twin = useStore((s) => s.document.twin);
  const workflow = twinWorkflow(twin);
  const replay = twin?.playback !== undefined;
  return (
    <aside className={classNames('panel twin-panel', className)} aria-label="Data">
      <PanelHeader title="Data">
        {twin !== undefined && <StatusChip tone={replay ? 'info' : 'ok'} text={replay ? 'Replay' : 'Live'} testId="twin-mode-chip" />}
      </PanelHeader>
      <div className="twin-panel__workflow">
        <WorkflowStrip label="Data set-up" steps={workflow.steps} currentId={workflow.next} onSelect={openStep} />
      </div>
      {workflow.next === null && <LiveReadingsSection />}
      <SourcesSection />
      {twin !== undefined && (
        <>
          <BindingsSection />
          <ColourMapSection />
          <ReplaySection />
        </>
      )}
    </aside>
  );
}
