// The workspace switch in the middle of the header: one word per job. Switching swaps the rail; the model and the tools stay.

import React from 'react';
import { useLayoutStore } from '@ui/store';
import { Icon } from '@ui/kit/Icon';
import { WORKSPACES } from './panelRegistry';
import { workspaceOfPanel } from '@ui/viewModel/workspacePanels';

export function WorkspaceSwitch(): React.ReactElement {
  const active = useLayoutStore((s) => workspaceOfPanel(s.sidebarTab));
  const selectWorkspace = useLayoutStore((s) => s.selectWorkspace);
  return (
    <nav className="workspace-switch" aria-label="Workspaces">
      {WORKSPACES.map(({ id, label, icon, description }) => (
        <button
          key={id}
          type="button"
          className="workspace-switch__btn"
          aria-label={label}
          aria-current={active === id ? 'true' : undefined}
          title={`${label} — ${description}`}
          onClick={() => selectWorkspace(id)}
        >
          <Icon name={icon} size={15} />
          <span className="workspace-switch__label">{label}</span>
        </button>
      ))}
    </nav>
  );
}
