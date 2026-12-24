// The rail of the current workspace and the one panel it opens. The rail always shows every panel of the workspace, in the same place:
// which job is open (Design, Analyze, …) is chosen in the header. Panel names, icons and counts come from the panel registry.

import React from 'react';
import { useLayoutStore, useStore } from '@ui/store';
import { Icon } from '@ui/components/Icon';
import { PanelHost } from '@ui/workspaces/PanelHost';
import { isPanelAvailable, workspacePanels, type PanelSpec } from '@ui/workspaces/panelRegistry';
import { homePanel, workspaceOfPanel, type PanelId } from '@ui/workspaces/workspacePanels';

interface RailButtonProps {
  spec: PanelSpec;
  active: boolean;
  /** Roving tabindex: one rail button in the Tab order. */
  focusable: boolean;
  onSelect: (tab: PanelId) => void;
}

function RailButton({ spec, active, focusable, onSelect }: RailButtonProps): React.ReactElement {
  const count = useStore((s) => spec.count(s.document));
  return (
    <button
      type="button"
      role="tab"
      id={`sidebar-tab-${spec.id}`}
      aria-selected={active}
      tabIndex={focusable ? 0 : -1}
      aria-controls={active ? 'sidebar-panel' : undefined}
      aria-label={count > 0 ? `${spec.label}, ${count > 99 ? '99+' : count}` : spec.label}
      title={`${spec.label} — ${spec.description}`}
      className={`rail-btn${active ? ' rail-btn--active' : ''}`}
      onClick={() => onSelect(spec.id)}
    >
      <Icon name={spec.icon} size={18} />
      <span className="rail-btn__caption" aria-hidden="true">
        {spec.label}
      </span>
    </button>
  );
}

/** ARIA tabs: Up/Down move focus, Home/End jump. */
function handleRailKeyDown(e: React.KeyboardEvent<HTMLElement>): void {
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (current === -1) return;
  const last = tabs.length - 1;
  const targets: Readonly<Record<string, number>> = {
    ArrowDown: current === last ? 0 : current + 1,
    ArrowUp: current === 0 ? last : current - 1,
    Home: 0,
    End: last,
  };
  const next = targets[e.key];
  if (next === undefined) return;
  e.preventDefault();
  tabs[next]?.focus();
}

export function Sidebar(): React.ReactElement {
  const sidebarTab = useLayoutStore((s) => s.sidebarTab);
  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const selectSidebarTab = useLayoutStore((s) => s.selectSidebarTab);
  const workspace = workspaceOfPanel(sidebarTab);
  // A stored panel whose plugin is not installed any more falls back to its workspace's first one.
  const openPanel = isPanelAvailable(sidebarTab) ? sidebarTab : homePanel(workspace);

  return (
    <aside aria-label="Sidebar" className={`sidebar${sidebarOpen ? '' : ' sidebar--collapsed'}`}>
      <div className="rail">
        <nav className="rail__tabs" role="tablist" aria-orientation="vertical" aria-label="Panels" onKeyDown={handleRailKeyDown}>
          {workspacePanels(workspace).map((spec) => (
            <RailButton
              key={spec.id}
              spec={spec}
              active={sidebarOpen && spec.id === openPanel}
              focusable={spec.id === openPanel}
              onSelect={selectSidebarTab}
            />
          ))}
        </nav>
      </div>
      {sidebarOpen && (
        <div className="sidebar__body" role="tabpanel" id="sidebar-panel" aria-labelledby={`sidebar-tab-${openPanel}`}>
          <PanelHost panel={openPanel} />
        </div>
      )}
    </aside>
  );
}
