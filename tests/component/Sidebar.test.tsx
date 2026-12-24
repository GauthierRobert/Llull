import { resetStore } from '../helpers/componentEntities';
import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { useLayoutStore } from '@ui/store';
import { localDispatch } from '../helpers/storeTestHelpers';
import { Sidebar } from '@ui/components/Sidebar';
import { PanelHost } from '@ui/workspaces/PanelHost';
import { WorkspaceSwitch } from '@ui/workspaces/WorkspaceSwitch';
import { WORKSPACES, workspacePanels } from '@ui/workspaces/panelRegistry';

const tab = (name: string): HTMLElement => screen.getByRole('tab', { name: new RegExp(`^${name}(,|$)`) });

beforeEach(() => {
  resetStore();
  useLayoutStore.setState({ sidebarTab: 'layers', sidebarOpen: true, lastPanels: {} });
});

describe('Sidebar', () => {
  it('shows every panel of the workspace on the rail, whether the document uses it or not', () => {
    render(<Sidebar />);
    expect(screen.getAllByRole('tab')).toHaveLength(workspacePanels('design').length);
    for (const spec of workspacePanels('design')) expect(tab(spec.label)).toHaveTextContent(spec.label);
    expect(screen.queryByRole('tab', { name: /^Studies/ })).toBeNull();
  });
  it('switches the rail with the workspace and comes back to the panel left there', async () => {
    render(
      <>
        <WorkspaceSwitch />
        <Sidebar />
      </>,
    );
    fireEvent.click(tab('History'));
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    expect(tab('Studies')).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('studies-panel')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Design' }));
    expect(tab('History')).toHaveAttribute('aria-selected', 'true');
  });
  it('names the open panel like its rail button and says what it is for', async () => {
    render(<Sidebar />);
    expect(await screen.findByRole('heading', { name: 'Layers' })).toBeDefined();
    expect(screen.getByText('Colours, visibility and locks')).toBeDefined();
  });
  it('switches panel when another tab is selected', async () => {
    render(<Sidebar />);
    expect(await screen.findByLabelText('Layer list')).toBeDefined();
    fireEvent.click(tab('Parameters'));
    expect(useLayoutStore.getState().sidebarTab).toBe('parameters');
    expect(tab('Parameters')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByLabelText('Layer list')).toBeNull();
  });
  it('collapses when the open tab is selected again', () => {
    render(<Sidebar />);
    fireEvent.click(tab('Layers'));
    expect(useLayoutStore.getState().sidebarOpen).toBe(false);
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });
  it('announces the panel item count in the tab name', () => {
    render(<Sidebar />);
    expect(screen.getByRole('tab', { name: 'Layers, 1' })).toBeDefined();
    act(() => void localDispatch('set_parameter', { name: 'width', expression: '10' }));
    expect(screen.getByRole('tab', { name: 'Parameters, 1' })).toBeDefined();
  });
});

describe('Sidebar — keyboard', () => {
  it('only the current tab is in the Tab order (roving tabindex)', () => {
    render(<Sidebar />);
    expect(tab('Layers')).toHaveAttribute('tabindex', '0');
    expect(tab('History')).toHaveAttribute('tabindex', '-1');
  });
  it('arrow keys and Home/End move focus between tabs', () => {
    render(<Sidebar />);
    const labels = workspacePanels('design').map((spec) => spec.label);
    const first = labels[0] ?? '';
    const last = labels[labels.length - 1] ?? '';
    const press = (key: string): void => void fireEvent.keyDown(document.activeElement as Element, { key });
    tab('Layers').focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(tab(labels[labels.indexOf('Layers') + 1] ?? ''));
    press('End');
    expect(document.activeElement).toBe(tab(last));
    press('ArrowDown');
    expect(document.activeElement).toBe(tab(first));
    press('ArrowUp');
    expect(document.activeElement).toBe(tab(last));
    press('Home');
    expect(document.activeElement).toBe(tab(first));
  });
});

describe('panel registry', () => {
  it('opens every panel of every workspace on an empty document, under its own name', async () => {
    const specs = WORKSPACES.flatMap(({ id }) => workspacePanels(id));
    expect(specs.length).toBeGreaterThan(20);
    for (const spec of specs) {
      expect(spec.description, spec.id).not.toBe('');
      const { unmount } = render(<PanelHost panel={spec.id} />);
      expect(await screen.findByRole('heading', { name: spec.label, level: 2 }, { timeout: 20_000 }), spec.id).toBeDefined();
      unmount();
    }
  }, 120_000);
});
