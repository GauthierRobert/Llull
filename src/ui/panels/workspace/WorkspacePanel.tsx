// Workspace Explorer tab (S3P-CPY-07): the System, Assembly, Space, WBS and Analysis hierarchies of the document as trees. Presentation only: the
// trees are the answer of the read-only `workspace_hierarchy` command (the same one the CLI calls); nothing here edits the document.

import React, { useMemo, useState } from 'react';
import { classNames } from '@ui/classNames';
import { Icon } from '@ui/components/Icon';
import { PanelEmpty, PanelHeader, PanelSection, StatusLine } from '@ui/panels/PanelParts';
import { runQuery } from '@ui/services/localQuery';
import { useDocumentWithoutSelection } from '@ui/store/useDocumentWithoutSelection';
import { parseWorkspaceTree, WORKSPACE_TABS, type WorkspaceNode, type WorkspaceTab } from './workspaceTree';

const TAB_LABEL: Readonly<Record<WorkspaceTab, string>> = {
  system: 'System',
  assembly: 'Assembly',
  space: 'Space',
  wbs: 'WBS',
  analysis: 'Analysis',
};
const TAB_EMPTY: Readonly<Record<WorkspaceTab, string>> = {
  system: 'No pipe lines, HVAC systems or containment runs.',
  assembly: 'No equipment or support assemblies.',
  space: 'No spaces.',
  wbs: 'No work packages.',
  analysis: 'No pipe stress models.',
};
const WITH_OBJECTS: ReadonlySet<WorkspaceTab> = new Set<WorkspaceTab>(['space', 'wbs']);

interface TreeRowsProps {
  nodes: readonly WorkspaceNode[];
  path: string;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
}

function TreeRows({ nodes, path, collapsed, onToggle }: TreeRowsProps): React.ReactElement {
  return (
    <ul className="workspace-tree" role={path === '' ? 'tree' : 'group'}>
      {nodes.map((node) => {
        const here = `${path}/${node.id}`;
        const branch = node.children.length > 0;
        const open = branch && !collapsed.has(here);
        return (
          <li key={here} role="treeitem" aria-expanded={branch ? open : undefined} aria-label={`${node.name} (${node.kind})`}>
            <div className={classNames('panel__row', 'workspace-row')}>
              {branch ? (
                <button
                  type="button"
                  className="building-row-btn"
                  aria-label={`${open ? 'Collapse' : 'Expand'} ${node.name}`}
                  onClick={() => onToggle(here)}
                >
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                  <span className="panel__row-main" title={node.id}>
                    {node.name}
                  </span>
                </button>
              ) : (
                <span className="workspace-leaf">
                  <span className="panel__row-main" title={node.id}>
                    {node.name}
                  </span>
                </span>
              )}
              <span className="panel__row-meta">{node.kind}</span>
            </div>
            {open && <TreeRows nodes={node.children} path={here} collapsed={collapsed} onToggle={onToggle} />}
          </li>
        );
      })}
    </ul>
  );
}

export function WorkspacePanel({ className }: { className?: string }): React.ReactElement {
  const document = useDocumentWithoutSelection();
  const [tab, setTab] = useState<WorkspaceTab>('system');
  const [includeObjects, setIncludeObjects] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const answer = useMemo(
    () => {
      const result = runQuery('workspace_hierarchy', { tab, ...(WITH_OBJECTS.has(tab) && includeObjects ? { includeObjects: true } : {}) });
      return { view: parseWorkspaceTree(result.data), summary: result.summary };
    },
    // the query reads the store document: re-run when the document (the dependency) or the choices change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [document, tab, includeObjects],
  );
  const toggle = (path: string): void => {
    const next = new Set(collapsed);
    if (!next.delete(path)) next.add(path);
    setCollapsed(next);
  };
  const { view } = answer;
  return (
    <div className={className} data-testid="workspace-panel">
      <PanelHeader title="Workspace" count={view?.nodes ?? 0} countLabel={`${view?.nodes ?? 0} nodes`} />
      <div role="tablist" aria-label="Workspace hierarchy" className="workspace-tabs">
        {WORKSPACE_TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            className={classNames('btn btn--sm', tab === name ? 'btn--primary' : 'btn--ghost')}
            onClick={() => setTab(name)}
          >
            {TAB_LABEL[name]}
          </button>
        ))}
      </div>
      {WITH_OBJECTS.has(tab) && (
        <label className="workspace-option">
          <input type="checkbox" checked={includeObjects} onChange={(event) => setIncludeObjects(event.target.checked)} />
          Show {tab === 'space' ? 'the objects inside each space' : 'the members of each package'}
        </label>
      )}
      <PanelSection title={TAB_LABEL[tab]}>
        {view === null ? (
          <StatusLine text={answer.summary} testId="workspace-refused" />
        ) : view.tree.length === 0 ? (
          <PanelEmpty icon="layers" message={TAB_EMPTY[tab]} compact />
        ) : (
          <TreeRows nodes={view.tree} path="" collapsed={collapsed} onToggle={toggle} />
        )}
        {view?.truncated === true && <StatusLine text={`Tree cut at ${view.maxNodes} nodes.`} testId="workspace-truncated" />}
      </PanelSection>
    </div>
  );
}
