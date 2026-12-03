import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DeleteButton, IconButton, ListRow, PanelSection, PanelTabs, StatusLine, WorkflowStrip } from '@ui/panels/PanelParts';

describe('ListRow', () => {
  it('selects through its main button and marks the selected / current row', () => {
    const onSelect = vi.fn();
    render(
      <ul>
        <ListRow selected current testId="row" label="Select wall W1" onSelect={onSelect}>
          <span>W1</span>
        </ListRow>
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Select wall W1' }));
    expect(onSelect).toHaveBeenCalledOnce();
    const row = screen.getByTestId('row');
    expect(row).toHaveClass('panel__row--selected');
    expect(row).toHaveAttribute('aria-current', 'true');
  });
  it('keeps row actions out of the main button and does not select on delete', () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn();
    render(
      <ul>
        <ListRow onSelect={onSelect} actions={<DeleteButton label="Delete wall W1" onDelete={onDelete} />}>
          W1
        </ListRow>
      </ul>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete wall W1' }));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('StatusLine', () => {
  it('renders a status role with the text and nothing when empty', () => {
    const { rerender } = render(<StatusLine text="Exported" testId="status" />);
    expect(screen.getByRole('status')).toHaveTextContent('Exported');
    rerender(<StatusLine text="" testId="status" />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('PanelSection action', () => {
  it('keeps the header action clickable next to a collapsible header without toggling the section', () => {
    const onAdd = vi.fn();
    render(
      <PanelSection title="Loads" collapsible action={<IconButton icon="plus" label="Add a load" onClick={onAdd} />}>
        <p>body</p>
      </PanelSection>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add a load' }));
    expect(onAdd).toHaveBeenCalledOnce();
    expect(screen.getByText('body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Loads' }));
    expect(screen.queryByText('body')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a load' })).toBeTruthy();
  });
});

describe('PanelTabs', () => {
  const tabs = [
    { id: 'setup', label: 'Set-up' },
    { id: 'checks', label: 'Checks', badge: '2', tone: 'bad' as const },
  ];
  it('marks the active tab, shows badges and selects on click and arrow keys (wrapping)', () => {
    const onSelect = vi.fn();
    render(<PanelTabs label="Views" idBase="t" tabs={tabs} active="setup" onSelect={onSelect} />);
    expect(screen.getByRole('tab', { name: 'Set-up' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Checks/ })).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('tab', { name: /Checks/ }));
    expect(onSelect).toHaveBeenLastCalledWith('checks');
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith('checks');
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'a' });
    expect(onSelect).toHaveBeenCalledTimes(3);
  });
});

describe('WorkflowStrip', () => {
  it('shows each step with its status and marks the current one', () => {
    const onSelect = vi.fn();
    render(
      <WorkflowStrip
        label="Workflow"
        currentId="mesh"
        onSelect={onSelect}
        steps={[
          { id: 'parts', label: 'Parts', status: 'done', detail: '1 part' },
          { id: 'mesh', label: 'Mesh', status: 'todo', detail: 'to do' },
          { id: 'solve', label: 'Solve', status: 'attention', detail: 'out of date' },
        ]}
      />,
    );
    expect(screen.getByTestId('workflow-step-parts')).toHaveAttribute('data-status', 'done');
    expect(screen.getByTestId('workflow-step-mesh')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('workflow-step-solve')).toHaveTextContent('!');
    fireEvent.click(screen.getByTestId('workflow-step-solve'));
    expect(onSelect).toHaveBeenCalledWith('solve');
  });
});
