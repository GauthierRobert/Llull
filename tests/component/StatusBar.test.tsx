import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@ui/store';
import { execute } from '@core/commands/registry';
import { useKernelStatusStore } from '@ui/store/kernelStatus';
import { createEmptyDocument } from '@core/model/types';
import { registerCommandCancel } from '@ui/store/commandCancel';
import { trackRunningCommand } from '@ui/store/runningCommandStore';
import { StatusBar } from '@ui/components/StatusBar';
import { localDispatch } from '../helpers/storeTestHelpers';

// Helpers

function resetStore(): void {
  useStore.setState({ document: createEmptyDocument(), lastSummary: null, liveStatus: 'connecting' });
}

/** Create a box entity via localDispatch (bypasses network), return its id. */
function createBox(): string {
  const result = localDispatch('add_box', { size: [2, 2, 2] });
  return result.affected[0]!;
}

// StatusBar — live indicator

describe('StatusBar — live indicator', () => {
  beforeEach(() => {
    resetStore();
  });
  it('shows "Live" when liveStatus is connected', () => {
    useStore.setState({ liveStatus: 'connected' });
    render(<StatusBar />);
    expect(screen.getByLabelText(/live sync: live/i)).toBeDefined();
  });
  it('shows "Offline (local)" when liveStatus is disconnected', () => {
    useStore.setState({ liveStatus: 'disconnected' });
    render(<StatusBar />);
    expect(screen.getByLabelText(/live sync: offline \(local\)/i)).toBeDefined();
  });
  it('shows "Connecting" text when liveStatus is connecting', () => {
    useStore.setState({ liveStatus: 'connecting' });
    render(<StatusBar />);
    expect(screen.getByLabelText(/live sync: connecting/i)).toBeDefined();
  });
});

// StatusBar — units display

describe('StatusBar — units', () => {
  beforeEach(() => {
    resetStore();
  });
  it('shows the document unit (mm by default)', () => {
    render(<StatusBar />);
    // The unit label value contains 'mm'
    expect(screen.getByText(/mm/)).toBeDefined();
  });
  it('shows the displayPrecision alongside the unit', () => {
    render(<StatusBar />);
    // Default precision is 3 → label shows "3dp"
    expect(screen.getByText(/3dp/)).toBeDefined();
  });
  it('reflects a changed unit after set_units dispatch', () => {
    localDispatch('set_units', { units: 'in', displayPrecision: 2 });
    render(<StatusBar />);
    // The units status item has aria-label "Units: in (2dp)"
    const unitsItem = screen.getByLabelText('Units: in (2dp)');
    expect(unitsItem).toBeDefined();
    expect(unitsItem.textContent).toContain('in');
    expect(unitsItem.textContent).toContain('2dp');
  });
});

// StatusBar — selection count

describe('StatusBar — selection count', () => {
  beforeEach(() => {
    resetStore();
  });
  it('shows "None" when nothing is selected', () => {
    render(<StatusBar />);
    expect(screen.getByText('None')).toBeDefined();
  });
  it('shows "1 entity" when a single entity is selected', () => {
    const id = createBox();
    useStore.getState().select([id]);
    render(<StatusBar />);
    expect(screen.getByText('1 entity')).toBeDefined();
  });
  it('shows "N entities" for multiple selected entities', () => {
    const id1 = createBox();
    const id2 = createBox();
    useStore.getState().select([id1, id2]);
    render(<StatusBar />);
    expect(screen.getByText('2 entities')).toBeDefined();
  });
  it('does not count selected ids that are not entities (building element ids)', () => {
    const id = createBox();
    useStore.getState().select([id, 'wall-1', 'level-2']);
    render(<StatusBar />);
    expect(screen.getByText('1 entity')).toBeDefined();
  });
});

// StatusBar — last summary

describe('StatusBar — last command summary', () => {
  beforeEach(() => {
    resetStore();
  });
  it('shows nothing for the summary when lastSummary is null', () => {
    useStore.setState({ lastSummary: null });
    render(<StatusBar />);
    // No summary text should appear
    expect(screen.queryByLabelText(/last command/i)).toBeNull();
  });
  it('shows the last summary string when set directly on the store', () => {
    // lastSummary is now set from the server response after dispatch.
    // Set it directly to test the rendering behavior.
    useStore.setState({ lastSummary: 'Box added at origin.' });
    render(<StatusBar />);
    // The summary span should contain the text
    const summaryEl = screen.getByLabelText(/last command/i);
    expect(summaryEl).toBeDefined();
    expect(summaryEl.textContent).toContain('Box added at origin.');
  });
  it('shows an explicit summary string set directly on the store', () => {
    useStore.setState({ lastSummary: 'Box created at origin.' });
    render(<StatusBar />);
    expect(screen.getByText('Box created at origin.')).toBeDefined();
  });
});

// StatusBar — entity count

describe('StatusBar — entity count', () => {
  beforeEach(() => {
    resetStore();
  });
  it('shows 0 entities for an empty document', () => {
    render(<StatusBar />);
    expect(screen.getByLabelText('Entities: 0')).toBeDefined();
  });
  it('counts entities in the document', () => {
    createBox();
    createBox();
    render(<StatusBar />);
    expect(screen.getByLabelText('Entities: 2')).toBeDefined();
  });
});

describe('StatusBar — geometry kernel', () => {
  beforeEach(resetStore);
  it('shows loading, then a clear failure message, and nothing once ready', () => {
    useKernelStatusStore.setState({ status: 'loading' });
    const { rerender } = render(<StatusBar />);
    expect(screen.getByText(/loading geometry kernel/i)).toBeDefined();
    act(() => useKernelStatusStore.getState().setStatus('failed'));
    rerender(<StatusBar />);
    expect(screen.getByRole('alert').textContent).toMatch(/failed to load/i);
    act(() => useKernelStatusStore.getState().setStatus('ready'));
    expect(screen.queryByText(/geometry kernel/i)).toBeNull();
  });
});

// StatusBar: degraded kernel chip (FR-INT-07, VC-INT-16)

describe('StatusBar: degraded kernel', () => {
  beforeEach(() => {
    resetStore();
    useKernelStatusStore.setState({ status: 'ready', degradedReason: null });
  });
  it('shows nothing while the exact kernel is the active one', () => {
    render(<StatusBar />);
    expect(screen.queryByText(/mesh kernel/i)).toBeNull();
  });
  it('shows "Mesh kernel (degraded)" with the reason in its tooltip while the exact kernel is unavailable', () => {
    useKernelStatusStore.setState({ degradedReason: 'llull-kernel binary not found' });
    render(<StatusBar />);
    const chip = screen.getByText('Mesh kernel (degraded)');
    expect(chip.getAttribute('title')).toContain('llull-kernel binary not found');
  });
});

describe('StatusBar selection label with instance-array members', () => {
  it('counts entities and members separately', () => {
    let doc = createEmptyDocument();
    doc = execute(doc, 'add_box', { size: [1, 1, 1] }).document;
    doc = execute(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' }).document;
    doc = execute(doc, 'add_instance_array', { componentId: 'bolt', counts: [3, 1, 1], step: [5, 0, 0] }).document;
    const arrayId = Object.keys(doc.instanceArrays ?? {})[0] as string;
    useStore.setState({ document: execute(doc, 'set_selection', { ids: [`${arrayId}#0`, `${arrayId}#1`] }).document });
    render(<StatusBar />);
    expect(screen.getByText('2 members')).toBeDefined();
  });
});

describe('StatusBar: a command that takes a while', () => {
  it('names it after a moment, offers Cancel, and goes away when it settles', () => {
    vi.useFakeTimers();
    try {
      const abort = vi.fn();
      const forget = registerCommandCancel('c-1', abort);
      const settled = trackRunningCommand('c-1', 'design_portal_frames');
      render(<StatusBar />);
      expect(screen.queryByTestId('working-notice')).toBeNull();
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.getByTestId('working-notice').textContent).toContain('Design portal frames…');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(abort).toHaveBeenCalledOnce();
      act(settled);
      forget();
      expect(screen.queryByTestId('working-notice')).toBeNull();
      const quick = trackRunningCommand('c-2', 'add_box');
      quick();
      act(() => void vi.advanceTimersByTime(600));
      expect(screen.queryByTestId('working-notice')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
