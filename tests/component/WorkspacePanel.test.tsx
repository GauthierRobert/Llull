import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useStore } from '@ui/store';
import { SIDEBAR_TAB_COUNTS, SIDEBAR_TAB_SPECS, isSidebarTabAvailable } from '@ui/components/sidebarTabs';
import { WorkspacePanel } from '@ui/panels/workspace/WorkspacePanel';
import { parseWorkspaceTree } from '@ui/panels/workspace/workspaceTree';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

function seed(): void {
  localDispatch('define_space', { name: 'U-100', kind: 'area', box: { min: [0, 0, 0], max: [9000, 9000, 9000] } });
  localDispatch('define_space', { name: 'KO-1', kind: 'keep_out', parentId: 'U-100', box: { min: [0, 0, 0], max: [1000, 1000, 2000] } });
  localDispatch('add_equipment', { name: 'Feed pump', mark: 'P-101', location: [500, 500], size: [600, 600, 800], weight: 650 });
  localDispatch('define_work_package', { id: 'CWA-1', kind: 'cwa', name: 'Unit 100' });
  localDispatch('define_work_package', { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
  localDispatch('define_work_package', { id: 'IWP-1', kind: 'iwp', parentId: 'CWP-1' });
}

const tab = (name: string): HTMLElement => screen.getByRole('tab', { name });

describe('WorkspacePanel', () => {
  beforeEach(resetStore);

  it('shows the System tab first with its empty state', () => {
    render(<WorkspacePanel />);
    expect(tab('System').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('No pipe lines, HVAC systems or containment runs.')).toBeDefined();
  });

  it('lists the spaces as a tree on the Space tab and collapses a branch', () => {
    seed();
    render(<WorkspacePanel />);
    fireEvent.click(tab('Space'));
    const tree = screen.getByRole('tree');
    expect(within(tree).getByRole('treeitem', { name: 'U-100 (area)' })).toBeDefined();
    expect(within(tree).getByRole('treeitem', { name: 'KO-1 (keep_out)' })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse U-100' }));
    expect(screen.queryByRole('treeitem', { name: 'KO-1 (keep_out)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand U-100' }));
    expect(screen.getByRole('treeitem', { name: 'KO-1 (keep_out)' })).toBeDefined();
  });

  it('adds the objects inside each space when asked', () => {
    seed();
    render(<WorkspacePanel />);
    fireEvent.click(tab('Space'));
    expect(screen.queryByRole('treeitem', { name: 'P-101 (equipment)' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /objects inside each space/ }));
    expect(screen.getAllByRole('treeitem', { name: 'P-101 (equipment)' }).length).toBeGreaterThan(0);
  });

  it('shows the work-package tree on the WBS tab', () => {
    seed();
    render(<WorkspacePanel />);
    fireEvent.click(tab('WBS'));
    expect(screen.getByRole('treeitem', { name: 'Unit 100 (cwa)' })).toBeDefined();
    expect(screen.getByRole('treeitem', { name: 'IWP-1 (iwp)' })).toBeDefined();
  });

  it('follows the document: a new space appears without reopening the panel', () => {
    render(<WorkspacePanel />);
    fireEvent.click(tab('Space'));
    expect(screen.getByText('No spaces.')).toBeDefined();
    act(() => void localDispatch('define_space', { name: 'AREA-1', kind: 'area', box: { min: [0, 0, 0], max: [1000, 1000, 1000] } }));
    expect(screen.getByRole('treeitem', { name: 'AREA-1 (area)' })).toBeDefined();
  });

  it('never changes the document: the history stays the same after browsing every tab', () => {
    seed();
    const before = useStore.getState().document;
    render(<WorkspacePanel />);
    for (const name of ['System', 'Assembly', 'Space', 'WBS', 'Analysis']) fireEvent.click(tab(name));
    expect(useStore.getState().document).toBe(before);
  });
});

describe('workspace sidebar tab and answer parsing', () => {
  it('is registered once the command exists and counts what it lists', () => {
    expect(SIDEBAR_TAB_SPECS.some((spec) => spec.tab === 'workspace')).toBe(true);
    expect(isSidebarTabAvailable('workspace', false)).toBe(true);
    resetStore();
    expect(SIDEBAR_TAB_COUNTS.workspace(useStore.getState().document)).toBe(0);
    seed();
    expect(SIDEBAR_TAB_COUNTS.workspace(useStore.getState().document)).toBe(5);
  });

  it('parseWorkspaceTree drops malformed nodes and answers null without a tree', () => {
    expect(parseWorkspaceTree(undefined)).toBeNull();
    expect(parseWorkspaceTree({ tree: 3, counts: {} })).toBeNull();
    const parsed = parseWorkspaceTree({
      tree: [{ id: 'a', kind: 'k', name: 'A', children: [{ id: 3 }, { id: 'b', kind: 'k', name: 'B' }] }, 'junk'],
      counts: { nodes: 2 },
      truncated: true,
      maxNodes: 5,
    });
    expect(parsed).toEqual({
      tree: [{ id: 'a', kind: 'k', name: 'A', children: [{ id: 'b', kind: 'k', name: 'B', children: [] }] }],
      nodes: 2,
      truncated: true,
      maxNodes: 5,
    });
  });
});
